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
              {'status': 'closed', 'photos': [{'fileUrl': '/uploads/old.jpg'}]},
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
}
