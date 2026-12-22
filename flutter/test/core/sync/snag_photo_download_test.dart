import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/sync/background_download_service.dart';

void main() {
  test('snagPhotoUrls: pending current-round evidence first, local paths skipped, deduped', () {
    final lists = <Map<String, dynamic>>[
      {
        'currentRound': 2,
        'rounds': [
          {
            'roundNumber': 1,
            'items': [
              // Closed in a previous round within the last 30 days → kept.
              {
                'status': 'closed',
                'closedAt': DateTime.now().subtract(const Duration(days: 3)).toIso8601String(),
                'photos': [{'fileUrl': '/uploads/old.jpg'}],
              },
              // Closed 90 days ago → outside the offline window, skipped.
              {
                'status': 'closed',
                'closedAt': DateTime.now().subtract(const Duration(days: 90)).toIso8601String(),
                'photos': [{'fileUrl': '/uploads/ancient.jpg'}],
              },
            ],
          },
          {
            'roundNumber': 2,
            'items': [
              {'status': 'closed', 'photos': [{'fileUrl': '/uploads/done.jpg'}]},
              {
                'status': 'rectified',
                'photos': [
                  {'fileUrl': '/uploads/before.jpg', 'type': 'before'},
                  {'fileUrl': 'https://x/after.jpg', 'type': 'after'},
                  {'fileUrl': '/data/user/0/local.jpg'},
                  {'fileUrl': '/uploads/before.jpg'},
                ],
              },
            ],
          },
        ],
      },
    ];
    expect(BackgroundDownloadService.snagPhotoUrls(lists), [
      '/uploads/before.jpg',
      'https://x/after.jpg',
      '/uploads/done.jpg',
      '/uploads/old.jpg',
    ]);
  });

  test('observationPhotoUrls: raised + rectification photos, resolved like the models', () {
    final urls = BackgroundDownloadService.observationPhotoUrls([
      '{"photoUrls":["/uploads/a.jpg","file:///local.jpg"],'
          '"rectificationPhotoUrls":["/uploads/r.jpg"]}',
      '{"photos":[{"url":"/uploads/b.jpg"}],"rectificationPhotos":["/uploads/a.jpg"]}',
      'not json',
    ]);
    expect(urls, hasLength(3));
    expect(urls[0], endsWith('/uploads/a.jpg'));
    expect(urls[1], endsWith('/uploads/r.jpg'));
    expect(urls[2], endsWith('/uploads/b.jpg'));
    expect(urls.every((u) => u.startsWith('http')), isTrue);
  });

  test('inspectionPhotoUrls: observation photos, closure evidence, image attachments only', () {
    final urls = BackgroundDownloadService.inspectionPhotoUrls([
      '{"detail":{"attachments":['
          '{"originalName":"d.pdf","mimeType":"application/pdf","originalUrl":"/uploads/d.pdf"},'
          '{"originalName":"m.jpg","mimeType":"image/jpeg","originalUrl":"/uploads/m.jpg","annotatedUrl":"/uploads/m_a.jpg"}]},'
          '"observations":[{"photos":["/uploads/o.jpg","file:///x.jpg"],"closureEvidence":["/uploads/c.jpg"]}],'
          '"workflow":{}}',
    ]);
    expect(urls, hasLength(3));
    expect(urls.any((u) => u.endsWith('/uploads/o.jpg')), isTrue);
    expect(urls.any((u) => u.endsWith('/uploads/c.jpg')), isTrue);
    expect(urls.any((u) => u.endsWith('/uploads/m_a.jpg')), isTrue);
  });

  test('incidentPhotoUrls: resolves and dedupes', () {
    final urls = BackgroundDownloadService.incidentPhotoUrls([
      '[{"photoUrls":["/uploads/i.jpg","/uploads/i.jpg"]},{"photoUrls":null}]',
    ]);
    expect(urls, hasLength(1));
    expect(urls.single, endsWith('/uploads/i.jpg'));
  });
}
