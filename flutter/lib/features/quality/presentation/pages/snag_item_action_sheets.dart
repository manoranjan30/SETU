import 'dart:io';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/media/image_annotation_page.dart';
import 'package:setu_mobile/core/media/photo_compressor.dart';
import 'package:setu_mobile/core/media/photo_edit_helper.dart';
import 'package:setu_mobile/core/media/photo_thumbnail_strip.dart';
import 'package:setu_mobile/injection_container.dart';

/// Result of [showRectifySheet] / [showCloseSheet] — the notes/remarks and
/// any photo URLs the user attached, or `null` if they cancelled.
class SnagActionInput {
  final String? notes;
  final List<String> photoUrls;
  const SnagActionInput({this.notes, this.photoUrls = const []});
}

/// Rectification form: notes + after-photos. Whether a photo is mandatory
/// depends on the current process step's `rectificationPhotoRequired` flag
/// ([photoRequired]) — admin-configured per step, not hard-coded.
Future<SnagActionInput?> showRectifySheet(BuildContext context, {bool photoRequired = false}) {
  return showModalBottomSheet<SnagActionInput>(
    context: context,
    isScrollControlled: true,
    builder: (_) => _PhotoNoteSheet(
      title: 'Mark Rectified',
      notesLabel: 'Rectification Notes',
      confirmLabel: 'Mark Rectified',
      photosLabel: photoRequired ? 'After Photos *' : 'After Photos (optional)',
      photoRequired: photoRequired,
    ),
  );
}

/// Close/desnag form: remarks + closure photos, mandatory when the current
/// process step's `desnagCompletionPhotoRequired` flag ([photoRequired]) is set.
///
/// [closingWhat] — e.g. "Snag 1 · Level 2 — QA Engineer" — is shown at the
/// top so the checker sees which snag stage and level the point closes at.
Future<SnagActionInput?> showCloseSheet(BuildContext context, {bool photoRequired = false, String? closingWhat}) {
  return showModalBottomSheet<SnagActionInput>(
    context: context,
    isScrollControlled: true,
    builder: (_) => _PhotoNoteSheet(
      title: 'De-snag Confirmed',
      subtitle: closingWhat,
      notesLabel: 'Closure Remarks',
      confirmLabel: 'Confirm De-snag',
      photosLabel: photoRequired ? 'De-snag Confirmed Photos *' : 'De-snag Confirmed Photos (optional)',
      photoRequired: photoRequired,
    ),
  );
}

/// Hold reason — required by the backend DTO (`HoldSnagItemDto.holdReason`
/// is non-optional), so the confirm button stays disabled until non-empty.
Future<String?> showHoldReasonSheet(BuildContext context) {
  return _showReasonDialog(context, title: 'Hold Snag Point', label: 'Reason', confirmLabel: 'Hold', requireNonEmpty: true);
}

/// Not-satisfactory remarks for [RejectRectificationEvent]. The DTO field
/// is technically optional, but requiring it here is a deliberate product
/// choice for a decent audit trail — it doesn't violate the API contract,
/// since a non-empty string is always valid input for an optional field.
Future<String?> showRejectRectificationSheet(BuildContext context) {
  return _showReasonDialog(
    context,
    title: 'Not Satisfactory',
    label: 'Remarks',
    confirmLabel: 'Reject',
    requireNonEmpty: true,
    confirmColor: Colors.red,
  );
}

Future<String?> _showReasonDialog(
  BuildContext context, {
  required String title,
  required String label,
  required String confirmLabel,
  required bool requireNonEmpty,
  MaterialColor? confirmColor,
}) {
  final ctrl = TextEditingController();
  return showDialog<String>(
    context: context,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setState) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: Text(title),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          maxLines: 3,
          onChanged: (_) => setState(() {}),
          decoration: InputDecoration(labelText: requireNonEmpty ? '$label *' : label, border: const OutlineInputBorder()),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(), child: const Text('Cancel')),
          FilledButton(
            onPressed: requireNonEmpty && ctrl.text.trim().isEmpty
                ? null
                : () => Navigator.of(ctx).pop(ctrl.text.trim()),
            style: confirmColor != null ? FilledButton.styleFrom(backgroundColor: confirmColor.shade700) : null,
            child: Text(confirmLabel),
          ),
        ],
      ),
    ),
  );
}

class _PhotoNoteSheet extends StatefulWidget {
  final String title;
  final String? subtitle;
  final String notesLabel;
  final String confirmLabel;
  final String photosLabel;
  final bool photoRequired;

  const _PhotoNoteSheet({
    required this.title,
    this.subtitle,
    required this.notesLabel,
    required this.confirmLabel,
    required this.photosLabel,
    this.photoRequired = false,
  });

  @override
  State<_PhotoNoteSheet> createState() => _PhotoNoteSheetState();
}

class _PhotoNoteSheetState extends State<_PhotoNoteSheet> {
  final _notesCtrl = TextEditingController();
  final List<String> _photoUrls = [];
  bool _uploading = false;
  bool _submitting = false;

  @override
  void dispose() {
    _notesCtrl.dispose();
    super.dispose();
  }

  Future<void> _addPhoto() async {
    final source = await showModalBottomSheet<ImageSource>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.camera_alt_outlined),
              title: const Text('Camera'),
              onTap: () => Navigator.of(ctx).pop(ImageSource.camera),
            ),
            ListTile(
              leading: const Icon(Icons.photo_library_outlined),
              title: const Text('Gallery'),
              onTap: () => Navigator.of(ctx).pop(ImageSource.gallery),
            ),
          ],
        ),
      ),
    );
    if (source == null) return;

    // Down-scale at capture (a 50–200 MP camera photo is 10–30 MB): the
    // markup editor opens faster and less temp storage is used. The final
    // upload size is set by PhotoCompressor below (≤1280 px, ~150–300 KB).
    final photo = await ImagePicker().pickImage(
        source: source,
        imageQuality: 90,
        maxWidth: PhotoCompressor.captureMaxPx,
        maxHeight: PhotoCompressor.captureMaxPx);
    if (photo == null || !mounted) return;

    // Markup editor (arrows, circles, text) — same as site observations.
    // Skipping/cancelling it keeps the original photo.
    final annotation = await ImageAnnotationPage.show(context, photo.path);
    if (!mounted) return;
    final sourcePath = annotation?.flattenedImagePath ?? photo.path;

    setState(() => _uploading = true);
    String? compressed;
    try {
      compressed = await PhotoCompressor.compress(sourcePath);
      try {
        // Online path: upload immediately and store the server URL.
        final result = await sl<SetuApiClient>().uploadFile(filePath: compressed);
        final url = result['url'] as String? ?? result['path'] as String? ?? '';
        if (url.isNotEmpty && mounted) setState(() => _photoUrls.add(url));
      } catch (_) {
        // Offline path: save a compressed copy locally — SyncService
        // uploads it once the queued rectify/close mutation is replayed.
        final localPath = await _savePhotoLocally(compressed);
        if (mounted) {
          setState(() => _photoUrls.add(localPath));
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(
            content: const Text('Photo saved locally — will upload when online.'),
            backgroundColor: Colors.orange.shade700,
          ));
        }
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
          content: Text('Could not capture photo. Please try again.'),
        ));
      }
    } finally {
      // Temp files only — the upload is done or a copy was saved in
      // pending_snag_photos.
      if (annotation != null) {
        PhotoCompressor.deleteTempFile(annotation.flattenedImagePath);
      }
      if (compressed != null) PhotoCompressor.deleteTempFile(compressed);
      PhotoCompressor.deleteTempFile(photo.path);
      if (mounted) setState(() => _uploading = false);
    }
  }

  /// Re-open an added photo in the markup editor before confirming.
  Future<void> _editPhoto(int index, String url) async {
    final newUrl = await editAddedPhoto(context, url);
    if (newUrl != null && mounted) setState(() => _photoUrls[index] = newUrl);
  }

  /// Saves a photo to the app's pending-snag-photos directory so it survives
  /// until [SyncService] can upload it alongside the queued mutation.
  Future<String> _savePhotoLocally(String sourcePath) async {
    final dir = await getApplicationDocumentsDirectory();
    final pendingDir = Directory(p.join(dir.path, 'pending_snag_photos'));
    await pendingDir.create(recursive: true);
    final fileName = '${DateTime.now().millisecondsSinceEpoch}_snag.jpg';
    final dest = File(p.join(pendingDir.path, fileName));
    await File(sourcePath).copy(dest.path);
    return dest.path; // absolute local path used as placeholder URL
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(
        left: 16, right: 16, top: 16,
        bottom: MediaQuery.of(context).viewInsets.bottom + 16,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(widget.title, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
          if (widget.subtitle != null) ...[
            const SizedBox(height: 8),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
              decoration: BoxDecoration(
                color: Colors.indigo.shade50,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: Colors.indigo.shade100),
              ),
              child: Text(widget.subtitle!,
                  style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: Colors.indigo.shade800)),
            ),
          ],
          const SizedBox(height: 12),
          TextField(
            controller: _notesCtrl,
            maxLines: 3,
            decoration: InputDecoration(labelText: widget.notesLabel, border: const OutlineInputBorder(), isDense: true),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Text(widget.photosLabel, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: Colors.grey.shade700)),
              const Spacer(),
              TextButton.icon(
                onPressed: _uploading ? null : _addPhoto,
                icon: _uploading
                    ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Icon(Icons.add_a_photo_outlined, size: 16),
                label: Text(_uploading ? 'Uploading…' : 'Add Photo'),
              ),
            ],
          ),
          if (_photoUrls.isNotEmpty)
            PhotoThumbnailStrip(
              photoUrls: _photoUrls,
              canDelete: true,
              onDelete: (url) => setState(() => _photoUrls.remove(url)),
              onEdit: _editPhoto,
            ),
          const SizedBox(height: 16),
          Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: const Text('Cancel'),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: FilledButton(
                  onPressed: _submitting || (widget.photoRequired && _photoUrls.isEmpty)
                      ? null
                      : () {
                          setState(() => _submitting = true);
                          Navigator.of(context).pop(SnagActionInput(
                            notes: _notesCtrl.text.trim().isEmpty ? null : _notesCtrl.text.trim(),
                            photoUrls: _photoUrls,
                          ));
                        },
                  child: Text(widget.confirmLabel),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
