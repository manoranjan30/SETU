import 'package:flutter/foundation.dart';

/// Central registry of every REST endpoint path used by the SETU app.
///
/// All paths are relative to [baseUrl] unless otherwise noted.
/// Parameterised routes are exposed as static methods that interpolate IDs
/// directly into the path string — Dio appends these to [baseUrl] at call time.
///
/// Never instantiate this class; it is a pure static namespace.
class ApiEndpoints {
  // Private constructor prevents accidental instantiation.
  ApiEndpoints._();

  // ---------------------------------------------------------------------------
  // Environment / base-URL resolution
  // ---------------------------------------------------------------------------

  // Read at compile time via --dart-define=SETU_ENV=dev|staging|prod.
  // Defaults to 'dev' so the app works out-of-the-box in a dev environment.
  static const String _environment =
      String.fromEnvironment('SETU_ENV', defaultValue: 'dev');

  // Allows the full base URL to be overridden at build time, e.g. when
  // pointing at a specific test server: --dart-define=SETU_BASE_URL=http://192.168.1.50:3000/api
  static const String _baseUrlOverride =
      String.fromEnvironment('SETU_BASE_URL', defaultValue: '');

  // ---------------------------------------------------------------------------
  // Runtime URL override (set by ServerConfigService from SharedPreferences).
  // Takes highest priority — allows testers to change the server without
  // rebuilding the APK. Survives hot-reload; cleared on cold restart unless
  // ServerConfigService re-loads it from SharedPreferences in main().
  // ---------------------------------------------------------------------------
  static String? _runtimeUrl;

  /// Sets the runtime base URL (called by [ServerConfigService] after the user
  /// selects a server in [ServerSetupPage] or on app startup from saved prefs).
  static void setRuntimeUrl(String url) => _runtimeUrl = url.trim();

  /// Clears the runtime override — falls back to compile-time resolution.
  static void clearRuntimeUrl() => _runtimeUrl = null;

  /// The compile-time resolved URL (dart-define chain, no runtime override).
  /// Exposed so [ServerSetupPage] can show it as the "Dev Default" preset.
  static String get compileTimeUrl {
    if (_baseUrlOverride.isNotEmpty) return _baseUrlOverride;
    switch (_environment) {
      case 'prod':    return productionUrl;
      case 'staging': return stagingUrl;
      default:        return devUrl;
    }
  }

  /// The effective base URL used by [SetuApiClient].
  ///
  /// Resolution order (highest priority first):
  /// 1. Runtime override set by [ServerConfigService] (user-selected in UI)
  /// 2. `SETU_BASE_URL` dart-define (build-time explicit override)
  /// 3. Environment-specific constant (`SETU_ENV` dart-define)
  /// 4. Falls back to [devUrl] for any unrecognised environment string.
  static String get baseUrl {
    if (_runtimeUrl != null && _runtimeUrl!.isNotEmpty) return _runtimeUrl!;
    return compileTimeUrl;
  }

  // Production URL (update when deploying)
  static const String productionUrl = 'https://api.setu.example.com/api';
  static const String stagingUrl = 'https://staging-api.setu.example.com/api';

  // Development URL: platform-aware defaults to avoid hardcoded LAN IPs.
  // - Android emulator -> host machine via 10.0.2.2
  // - iOS simulator / desktop / web -> localhost
  // - Physical devices should use SETU_BASE_URL with your machine IP/hostname.
  static String get devUrl {
    // kIsWeb is a compile-time constant — the switch below is skipped on web.
    if (kIsWeb) return 'http://localhost:3000/api';

    switch (defaultTargetPlatform) {
      case TargetPlatform.android:
        // Android emulator routes "10.0.2.2" to the host machine's loopback,
        // which is where the NestJS server listens on port 3000.
        return 'http://10.0.2.2:3000/api';
      case TargetPlatform.iOS:
      case TargetPlatform.macOS:
      case TargetPlatform.windows:
      case TargetPlatform.linux:
      case TargetPlatform.fuchsia:
        // All non-Android platforms that run simulators or as desktop apps
        // can reach the local server via the standard loopback address.
        return 'http://localhost:3000/api';
    }
  }

  // ==================== AUTH ENDPOINTS ====================
  static const String login = '/auth/login';
  static const String loginVerifyOtp = '/auth/login/verify-otp';
  static const String profile = '/auth/profile';
  static const String refreshToken = '/auth/refresh';

  // ==================== QR SIGNATURE SESSION ENDPOINTS ====================
  static String mobileSignatureSession(String token) =>
      '/quality/inspections/mobile-signature-sessions/$token';
  static String mobileSignatureSessionConfirm(String token) =>
      '/quality/inspections/mobile-signature-sessions/$token/confirm';

  // ==================== EPS/PROJECT ENDPOINTS ====================
  // Get all EPS nodes for user (same as web uses)
  static const String myProjects = '/eps';
  static const String epsNode = '/eps'; // /eps/:id
  static const String epsChildren = '/eps'; // /eps/:id/children

  // ==================== EXECUTION/PROGRESS ENDPOINTS ====================

  /// POST /execution/:projectId/measurements
  /// Submits one or more quantity measurement entries for a project.
  static String measurements(int projectId) =>
      '/execution/$projectId/measurements';

  /// GET /execution/:projectId/logs
  /// Fetches the history of submitted progress logs for a project.
  static String progressLogs(int projectId) => '/execution/$projectId/logs';

  /// PATCH /execution/logs/:logId
  /// Updates the quantity of an existing progress log entry.
  static String updateLog(int logId) => '/execution/logs/$logId';

  /// DELETE /execution/logs/:logId
  /// Permanently removes a progress log entry (typically requires approval role).
  static String deleteLog(int logId) => '/execution/logs/$logId';

  /// GET /execution/breakdown/:activityId/:epsNodeId
  /// Returns how total progress is split across vendors for a specific
  /// activity at a specific EPS node (tower/floor).
  static String executionBreakdown(int activityId, int epsNodeId) =>
      '/execution/breakdown/$activityId/$epsNodeId';

  /// GET /execution/has-micro/:activityId
  /// Quick check — returns {hasMicro: bool} without fetching the full schedule.
  /// Used to decide whether to show the micro-schedule progress entry UI.
  static String hasMicroSchedule(int activityId) =>
      '/execution/has-micro/$activityId';

  /// POST /execution/progress/micro
  /// Saves progress entries that belong to a micro-schedule (sub-activity level).
  static const String saveMicroProgress = '/execution/progress/micro';

  /// GET /execution/:projectId/approvals/pending
  /// Returns logs awaiting approval from the current user's role.
  static String pendingApprovals(int projectId) =>
      '/execution/$projectId/approvals/pending';

  /// POST /execution/approve
  /// Bulk-approve a list of progress log IDs.
  static const String approveMeasurements = '/execution/approve';

  /// POST /execution/reject
  /// Bulk-reject a list of progress log IDs with a mandatory reason.
  static const String rejectMeasurements = '/execution/reject';

  // ==================== MICRO SCHEDULE ENDPOINTS ====================

  /// GET /micro-schedules/delay-reasons
  /// Returns the master list of standard delay reason codes.
  static const String delayReasons = '/micro-schedules/delay-reasons';

  /// POST /micro-schedules
  /// Creates a new micro-schedule (weekly look-ahead plan) for an activity.
  static const String createMicroSchedule = '/micro-schedules';

  /// GET /micro-schedules/:id
  static String microSchedule(int id) => '/micro-schedules/$id';

  /// GET /micro-schedules/project/:projectId
  /// Lists all micro-schedules for a given project.
  static String microSchedulesByProject(int projectId) =>
      '/micro-schedules/project/$projectId';

  /// GET /micro-schedules/activity/:activityId
  /// Lists micro-schedules filtered to a single planning activity.
  static String microSchedulesByActivity(int activityId) =>
      '/micro-schedules/activity/$activityId';

  /// POST /micro-schedules/activities
  /// Creates a new micro-schedule activity (a sub-task under a micro-schedule).
  static const String createMicroActivity = '/micro-schedules/activities';

  /// GET /micro-schedules/activities/:id
  static String microActivity(int id) => '/micro-schedules/activities/$id';

  /// GET /micro-schedules/:id/activities
  /// Returns all micro-schedule activities belonging to a specific schedule.
  static String microScheduleActivities(int microScheduleId) =>
      '/micro-schedules/$microScheduleId/activities';

  // ==================== DAILY LOG ENDPOINTS ====================

  /// POST /micro-schedules/logs
  /// Records a daily progress log entry against a micro-schedule activity.
  static const String createDailyLog = '/micro-schedules/logs';

  /// GET /micro-schedules/logs/:id
  static String dailyLog(int id) => '/micro-schedules/logs/$id';

  /// GET /micro-schedules/activities/:id/logs
  /// Returns all daily logs for a given micro-schedule activity.
  static String activityLogs(int activityId) =>
      '/micro-schedules/activities/$activityId/logs';

  /// GET /micro-schedules/activities/:id/logs/range
  /// Returns daily logs filtered by a date range (query params: from, to).
  static String activityLogsByRange(int activityId) =>
      '/micro-schedules/activities/$activityId/logs/range';

  /// GET /micro-schedules/:id/logs/today
  /// Convenience endpoint — returns only today's logs for a micro-schedule.
  static String todayLogs(int microScheduleId) =>
      '/micro-schedules/$microScheduleId/logs/today';

  /// PATCH /micro-schedules/logs/:id
  static String updateDailyLog(int id) => '/micro-schedules/logs/$id';

  /// DELETE /micro-schedules/logs/:id
  static String deleteDailyLog(int id) => '/micro-schedules/logs/$id';

  // ==================== PLANNING ENDPOINTS ====================

  /// GET /planning/:projectId/execution-ready?wbsNodeId=:epsNodeId
  ///
  /// Returns activities that have been released for on-site execution at the
  /// given EPS node.  The backend recursively includes all descendant EPS
  /// nodes, so passing a floor ID returns that floor's activities AND any
  /// activities from units or sub-zones beneath it.
  /// NOTE: projectId must be the real project ID (not the EPS node ID).
  static String executionReady(int projectId) =>
      '/planning/$projectId/execution-ready';

  /// GET /planning/:projectId/execution-ready/by-node[?nodeIds=1,2]
  /// Every leaf node's work packages in ONE call:
  /// `{projectId, generatedAt, nodes: [{epsNodeId, activities: [...]}]}`.
  /// Older servers answer 404 → fall back to [executionReady] per leaf.
  static String executionReadyByNode(int projectId) =>
      '/planning/$projectId/execution-ready/by-node';

  /// POST /planning/activities/:id/complete
  /// Marks an activity as fully COMPLETED and sets today as the actual finish date.
  /// Mirrors the web app's "Mark Complete" button on each activity card.
  static String activityComplete(int activityId) =>
      '/planning/activities/$activityId/complete';

  /// GET /planning/projects/:projectId/activities (NOT USED - endpoint does not exist)
  ///
  /// Kept for reference only. Use [executionReady] instead.
  /// Calling this will result in a 404 from the backend.
  static String projectActivities(int projectId) =>
      '/planning/projects/$projectId/activities';

  /// GET /planning/activities/:id
  /// Returns the full detail of a single planning activity by its database ID.
  static String activity(int id) => '/planning/activities/$id';

  // ==================== BOQ ENDPOINTS ====================

  /// GET /boq/project/:projectId
  /// Returns all Bill-of-Quantities entries for a project.
  static String projectBoq(int projectId) => '/boq/project/$projectId';

  /// GET /boq/:id/items
  /// Returns the line items under a specific BOQ document.
  static String boqItems(int boqId) => '/boq/$boqId/items';

  // ==================== URL RESOLVER ====================

  /// Converts a server-relative path (e.g. `/uploads/abc.jpg`) to a fully
  /// qualified URL using the current [baseUrl] origin.
  ///
  /// This is necessary because the backend stores only the path portion of
  /// uploaded file URLs in the database (e.g. `/uploads/uuid.jpg`), but
  /// widgets like `CachedNetworkImage` require absolute `http://...` URLs.
  ///
  /// Absolute URLs (those starting with `http`) are returned unchanged so
  /// that production URLs pointing to CDN hosts are not corrupted.
  static String resolveUrl(String url) {
    if (url.isEmpty) return url;

    // Extract only scheme + host + port from baseUrl, discarding the `/api`
    // path prefix — uploaded files are served from the server root, not /api.
    final base = Uri.parse(baseUrl);

    // Don't include the port when it's the default for the scheme (80 for
    // HTTP, 443 for HTTPS). Tunnel/CDN proxies like ngrok reject explicit
    // default ports (e.g. https://abc.ngrok.io:443 fails, without port works).
    final isDefaultPort = (base.scheme == 'http' && base.port == 80) ||
        (base.scheme == 'https' && base.port == 443) ||
        base.port == 0;
    final origin = isDefaultPort
        ? '${base.scheme}://${base.host}'
        : '${base.scheme}://${base.host}:${base.port}';

    // If the URL is already absolute (http/https), extract just the path so
    // we can rebuild it with the CURRENT server origin. This fixes old records
    // stored in the DB with a stale host (e.g. 10.0.2.2, a dev tunnel URL, or
    // a previous ngrok address) that would fail on real devices / prod.
    if (url.startsWith('http://') || url.startsWith('https://')) {
      try {
        final parsed = Uri.parse(url);
        final path = parsed.path; // e.g. /uploads/uuid.jpg
        return path.startsWith('/') ? '$origin$path' : '$origin/$path';
      } catch (_) {
        return url; // malformed URL: return as-is
      }
    }

    // Relative path — just prepend the current origin.
    return url.startsWith('/') ? '$origin$url' : '$origin/$url';
  }

  // ==================== FILE UPLOAD ENDPOINTS ====================

  /// POST /files/upload
  /// Accepts multipart/form-data with a `file` field and optional metadata.
  static const String uploadFile = '/files/upload';

  /// GET /files/:id
  /// Downloads a previously-uploaded file by its database ID.
  static String downloadFile(int id) => '/files/$id';

  // ==================== QUALITY ENDPOINTS ====================

  /// GET /eps/:projectId/tree
  /// Returns the full nested EPS hierarchy for a project, used to populate
  /// the location picker in the quality inspection form.
  static String epsTree(int projectId) => '/eps/$projectId/tree';

  /// GET /eps/:projectId/profile
  /// Returns the project's `ProjectProfile` record — company/project logos,
  /// owning company, type, location, budget, schedule, etc. Verified against
  /// `backend/src/eps/eps.controller.ts:getProfile` and
  /// `eps/project-profile.entity.ts`.
  static String projectProfile(int projectId) => '/eps/$projectId/profile';

  /// GET /quality/activity-lists?projectId=X&epsNodeId=Y
  /// Returns QC activity lists (checklists) scoped to a project and optionally
  /// a specific EPS node (e.g., filter to a particular floor).
  static const String qualityActivityLists = '/quality/activity-lists';

  /// GET /quality/activity-lists/:listId/activities
  /// Returns the individual checkable activities within a QC activity list.
  static String qualityListActivities(int listId) =>
      '/quality/activity-lists/$listId/activities';

  /// GET /quality/inspections  (query: projectId, epsNodeId?, listId?)
  /// Returns the list of inspection requests (RFIs) with optional filters.
  static const String qualityInspections = '/quality/inspections';

  /// GET /quality/inspections/:id
  /// Returns a single inspection with its full checklist stages and items.
  static String qualityInspection(int id) => '/quality/inspections/$id';


  /// POST /quality/inspections — Raise RFI
  /// Creates a new inspection request against a specific activity and location.
  static const String raiseRfi = '/quality/inspections';

  /// PATCH /quality/inspections/:id/status — Approve / Reject
  /// Used for the legacy single-step approval (non-workflow path).
  static String inspectionStatus(int id) => '/quality/inspections/$id/status';

  /// PATCH /quality/inspections/stage/:stageId — Save checklist stage
  /// Saves the status and item responses for one checklist stage.
  static String inspectionStage(int stageId) =>
      '/quality/inspections/stage/$stageId';

  /// GET /quality/inspections/:id/workflow — Fetch workflow run + steps
  /// Returns the multi-step approval workflow state for an inspection.
  static String inspectionWorkflow(int id) =>
      '/quality/inspections/$id/workflow';

  /// POST /quality/inspections/:id/workflow/advance — Approve current step
  /// Moves the workflow to the next step; optionally attaches a digital signature.
  static String advanceWorkflow(int id) =>
      '/quality/inspections/$id/workflow/advance';

  /// POST /quality/inspections/:id/workflow/reject — Reject via workflow
  /// Rejects the inspection at the current workflow step; comments are mandatory.
  static String rejectWorkflow(int id) =>
      '/quality/inspections/$id/workflow/reject';

  /// POST /quality/inspections/:id/workflow/delegate — Delegate current step
  /// Reassigns the current pending step to another user (e.g., deputy).
  static String delegateWorkflow(int id) =>
      '/quality/inspections/$id/workflow/delegate';

  /// POST /quality/inspections/:id/workflow/reverse — Reverse (undo) approval
  /// Allows a previously-approved step to be undone (admin/senior QC action).
  static String reverseWorkflow(int id) =>
      '/quality/inspections/$id/workflow/reverse';

  /// GET /quality/inspections/my-pending?projectId=X
  /// Returns only inspections where the current user is the next approver.
  static const String myPendingInspections = '/quality/inspections/my-pending';

  /// POST /quality/inspections/:id/stages/:stageId/approve — Sign off a stage
  static String approveStage(int id, int stageId) =>
      '/quality/inspections/$id/stages/$stageId/approve';

  /// POST /quality/inspections/:id/final-approve — Grant final approval
  /// Marks the inspection as fully approved after all workflow steps pass.
  static String finalApprove(int id) =>
      '/quality/inspections/$id/final-approve';

  /// GET /quality/inspections/unit-progress?projectId=X&epsNodeId=Y
  /// Returns per-unit inspection completion percentages for dashboard tiles.
  static const String inspectionUnitProgress =
      '/quality/inspections/unit-progress';

  /// GET /quality/inspections/:id/report — Download PDF report as bytes
  static String inspectionReport(int id) => '/quality/inspections/$id/report';

  /// GET /quality/:projectId/structure/floor/:floorId
  /// Returns the unit/room structure under a specific floor EPS node.
  /// Used to populate the unit selector when raising Unit Wise RFIs.
  static String floorStructure(int projectId, int floorId) =>
      '/quality/$projectId/structure/floor/$floorId';

  /// GET /quality/activities/:id/observations
  /// Returns the list of QC observations raised against a specific activity.
  static String activityObservations(int activityId) =>
      '/quality/activities/$activityId/observations';

  /// POST /quality/activities/:id/observation — Raise observation
  /// Creates a new non-conformance observation linked to an activity (QC Inspector).
  static String raiseObservation(int activityId) =>
      '/quality/activities/$activityId/observation';

  /// PATCH /quality/activities/:actId/observation/:obsId/resolve
  /// Site engineer submits rectification evidence to close an observation.
  static String resolveObservation(int activityId, String obsId) =>
      '/quality/activities/$activityId/observation/$obsId/resolve';

  /// PATCH /quality/activities/:actId/observation/:obsId/close
  /// QC Inspector closes the observation after verifying rectification.
  static String closeObservation(int activityId, String obsId) =>
      '/quality/activities/$activityId/observation/$obsId/close';

  /// DELETE /quality/activities/:actId/observation/:obsId
  static String deleteActivityObservation(int activityId, String obsId) =>
      '/quality/activities/$activityId/observation/$obsId';

  // ==================== QUALITY SITE OBSERVATION ENDPOINTS ====================

  /// GET /quality/site-observations?projectId=X&status=Y&severity=Z
  /// Lists free-form quality site observations with optional filter params.
  static const String qualitySiteObservations = '/quality/site-observations';

  /// GET /quality/site-observations/:id
  /// Returns the detail of a single quality site observation.
  static String qualitySiteObservation(String id) =>
      '/quality/site-observations/$id';

  /// GET /quality/:projectId/observation-ncr — full register (Observation +
  /// NCR rows); mobile filters client-side for `type == NCR`.
  static String observationNcrRegister(int projectId) =>
      '/quality/$projectId/observation-ncr';

  /// PUT /quality/observation-ncr/:id — manual NCR field edits (root cause,
  /// corrective action, target date, status).
  static String observationNcr(int id) => '/quality/observation-ncr/$id';

  /// DELETE /quality/observation-ncr/:id
  static String deleteObservationNcr(int id) => '/quality/observation-ncr/$id';

  /// PATCH /quality/site-observations/:id/rectify
  /// Site team submits rectification notes + photos for a quality observation.
  static String rectifyQualitySiteObs(String id) =>
      '/quality/site-observations/$id/rectify';

  /// PATCH /quality/site-observations/:id/close
  /// QC Inspector closes a quality observation after rectification is verified.
  static String closeQualitySiteObs(String id) =>
      '/quality/site-observations/$id/close';

  /// DELETE /quality/site-observations/:id
  static String deleteQualitySiteObs(String id) =>
      '/quality/site-observations/$id';

  // ==================== EHS SITE OBSERVATION ENDPOINTS ====================

  /// GET /ehs/site-observations?projectId=X&status=Y&severity=Z
  /// Lists EHS (Environment, Health & Safety) site observations with filters.
  static const String ehsSiteObservations = '/ehs/site-observations';

  /// GET /ehs/site-observations/:id
  static String ehsSiteObservation(String id) =>
      '/ehs/site-observations/$id';

  /// PATCH /ehs/site-observations/:id/rectify
  /// Site team submits corrective action details for an EHS observation.
  static String rectifyEhsSiteObs(String id) =>
      '/ehs/site-observations/$id/rectify';

  /// PATCH /ehs/site-observations/:id/close
  /// EHS officer closes an observation after corrective action is verified.
  static String closeEhsSiteObs(String id) =>
      '/ehs/site-observations/$id/close';

  /// DELETE /ehs/site-observations/:id
  static String deleteEhsSiteObs(String id) =>
      '/ehs/site-observations/$id';

  /// GET /quality/inspections/active-vendors?projectId=X
  /// Returns vendors who have active (ongoing) inspections in the project.
  /// Used to populate the vendor filter in the approvals dashboard.
  static const String activeVendors = '/quality/inspections/active-vendors';

  /// GET /quality/inspections/eligible-approvers/list?projectId=X
  /// Returns users who can approve inspections in the project (for delegation picker).
  static const String eligibleApprovers =
      '/quality/inspections/eligible-approvers/list';

  /// GET /quality/inspections/related-options?projectId=X&epsNodeId=Y
  /// Returns checklist/activity groups with selectable RFI children for the
  /// "Link Previous Checklist RFIs" tree picker.
  static const String relatedChecklistOptions =
      '/quality/inspections/related-options';

  /// POST /quality/inspections/attachment-drafts (multipart)
  /// Uploads an RFI attachment before the RFI itself exists — the returned
  /// draft id is bound to the inspection at create time via
  /// `attachmentDraftIds`.
  static const String attachmentDrafts =
      '/quality/inspections/attachment-drafts';

  /// DELETE /quality/inspections/attachment-drafts/:attachmentId
  static String deleteAttachmentDraft(String attachmentId) =>
      '/quality/inspections/attachment-drafts/$attachmentId';

  /// GET /quality/inspections/:id/attachments
  static String inspectionAttachments(int inspectionId) =>
      '/quality/inspections/$inspectionId/attachments';

  /// POST /quality/inspections/:id/attachments (multipart)
  static String addInspectionAttachment(int inspectionId) =>
      '/quality/inspections/$inspectionId/attachments';

  /// DELETE /quality/inspections/:id/attachments/:attachmentId
  static String deleteInspectionAttachment(int inspectionId, String attachmentId) =>
      '/quality/inspections/$inspectionId/attachments/$attachmentId';

  /// POST /quality/inspections/add-go
  /// Reserves the next single GO number for a floor RFI series (GO 1 → GO 2,
  /// GO 2 → GO 3, …). The caller raises the reserved GO immediately
  /// afterward via the existing inspection-create flow rather than picking
  /// an upfront part count (the old `/expand-go` bulk endpoint).
  static const String addGo = '/quality/inspections/add-go';

  // ==================== USER PROFILE ENDPOINTS ====================

  /// GET/PUT /users/me
  /// GET returns the authenticated user's full profile.
  /// PUT accepts updated fields (displayName, email, phone, designation).
  static const String userMe = '/users/me';

  /// GET/PUT /users/me/signature
  /// GET returns {signatureData, signatureUpdatedAt}.
  /// PUT accepts {signatureData} as a base64-encoded PNG data URI.
  static const String userSignature = '/users/me/signature';

  /// PUT /users/me/password
  /// Accepts {currentPassword, newPassword}. Returns 200 on success, 401 if current password is wrong.
  static const String userPassword = '/users/me/password';

  // ==================== DESIGN MODULE ENDPOINTS ====================

  /// GET /design/categories
  /// Returns all drawing categories (hierarchical — ARCH, STR, MEP, etc.)
  static const String designCategories = '/design/categories';

  /// GET /design/:projectId/register?categoryId=X
  /// Returns the drawing register for a project, with currentRevision eagerly loaded.
  static String designRegister(int projectId) => '/design/$projectId/register';

  /// GET /design/:projectId/register/:registerId/revisions
  /// Returns all revisions for a specific drawing register item.
  static String designRevisions(int projectId, int registerId) =>
      '/design/$projectId/register/$registerId/revisions';

  /// GET /design/:projectId/download/:revisionId
  /// Streams the file for download. Requires auth token in header.
  static String designDownload(int projectId, int revisionId) =>
      '/design/$projectId/download/$revisionId';

  // ==================== FCM / PUSH NOTIFICATION ENDPOINTS ====================

  /// POST /users/fcm-token — Register/update device FCM token
  /// Called after login to ensure the backend can send push notifications to
  /// this specific device.
  static const String fcmToken = '/users/fcm-token';

  /// DELETE /users/fcm-token — Clear device FCM token on logout
  static const String clearFcmToken = '/users/fcm-token';

  /// GET /app/config?platform=android — App version config (no auth required)
  static String appConfig(String platform) => '/app/config?platform=$platform';

  // ==================== LABOR ENDPOINTS ====================

  /// GET /labor/categories?projectId=X
  /// Returns the master list of labour trade categories (e.g. Mason, Carpenter).
  static const String laborCategories = '/labor/categories';

  /// GET /labor/presence/:projectId?date=YYYY-MM-DD
  /// Returns labor attendance/presence records for a project on a given date.
  static String laborPresence(int projectId) => '/labor/presence/$projectId';

  // ==================== QUALITY POUR CARD ENDPOINTS ====================

  /// GET/PUT /quality/inspections/:id/pour-card
  static String pourCard(int inspectionId) =>
      '/quality/inspections/$inspectionId/pour-card';

  /// POST /quality/inspections/:id/pour-card/submit
  static String pourCardSubmit(int inspectionId) =>
      '/quality/inspections/$inspectionId/pour-card/submit';

  /// POST /quality/inspections/:id/pour-card/approve
  static String pourCardApprove(int inspectionId) =>
      '/quality/inspections/$inspectionId/pour-card/approve';

  /// POST /quality/inspections/:id/pour-card/reject
  static String pourCardReject(int inspectionId) =>
      '/quality/inspections/$inspectionId/pour-card/reject';

  /// GET /quality/inspections/:id/pour-card/pdf
  static String pourCardPdf(int inspectionId) =>
      '/quality/inspections/$inspectionId/pour-card/pdf';

  /// GET /quality/inspections/card-approvals/pending?projectId=X — pour
  /// card / pre-pour clearance card approvals currently actionable by the
  /// logged-in user (or any, if admin). Verified against
  /// `quality-pour-card.controller.ts:listPendingCardApprovals`; the only
  /// query param is `projectId`.
  static String cardApprovalsPending(int projectId) =>
      '/quality/inspections/card-approvals/pending?projectId=$projectId';

  // ==================== QUALITY PRE-POUR CLEARANCE ENDPOINTS ====================

  /// GET/PUT /quality/inspections/:id/pre-pour-clearance
  static String clearanceCard(int inspectionId) =>
      '/quality/inspections/$inspectionId/pre-pour-clearance';

  /// POST /quality/inspections/:id/pre-pour-clearance/submit
  static String clearanceCardSubmit(int inspectionId) =>
      '/quality/inspections/$inspectionId/pre-pour-clearance/submit';

  /// POST /quality/inspections/:id/pre-pour-clearance/approve
  static String clearanceCardApprove(int inspectionId) =>
      '/quality/inspections/$inspectionId/pre-pour-clearance/approve';

  /// POST /quality/inspections/:id/pre-pour-clearance/reject
  static String clearanceCardReject(int inspectionId) =>
      '/quality/inspections/$inspectionId/pre-pour-clearance/reject';

  /// GET /quality/inspections/:id/pre-pour-clearance/pdf
  static String clearanceCardPdf(int inspectionId) =>
      '/quality/inspections/$inspectionId/pre-pour-clearance/pdf';

  /// POST /quality/inspections/:id/pre-pour-clearance/signoffs/:signoffId/qr
  static String clearanceCardSignoffQr(int inspectionId, String signoffId) =>
      '/quality/inspections/$inspectionId/pre-pour-clearance/signoffs/$signoffId/qr';

  /// POST /quality/inspections/:id/pre-pour-clearance/attachments  (multipart)
  static String clearanceCardAttachments(int inspectionId) =>
      '/quality/inspections/$inspectionId/pre-pour-clearance/attachments';

  /// DELETE /quality/inspections/:id/pre-pour-clearance/attachments/:attachmentId
  static String clearanceCardAttachment(int inspectionId, String attachmentId) =>
      '/quality/inspections/$inspectionId/pre-pour-clearance/attachments/$attachmentId';

  // ==================== CONCRETE GRADES ENDPOINTS ====================

  /// GET/POST /quality/:projectId/concrete-grades
  static String concreteGrades(int projectId) =>
      '/quality/$projectId/concrete-grades';

  /// PUT /quality/concrete-grades/:id
  static String concreteGrade(int id) => '/quality/concrete-grades/$id';

  // ==================== CUBE TEST REGISTER ENDPOINTS ====================

  /// GET/POST /quality/:projectId/cube-test-register
  // Material ITP / receipts (quality material testing workflow)
  static String materialItps(int projectId) => '/quality/$projectId/material-itps';
  static String materialReceipts(int projectId) =>
      '/quality/$projectId/material-receipts';
  static String materialEvidence(int projectId) =>
      '/quality/$projectId/material-evidence';

  static String cubeTestRegister(int projectId) =>
      '/quality/$projectId/cube-test-register';

  /// PUT /quality/cube-test-register/:id
  static String cubeTestRecord(int id) => '/quality/cube-test-register/$id';

  /// POST /quality/cube-test-register/:id/approve
  static String cubeTestApprove(int id) =>
      '/quality/cube-test-register/$id/approve';

  // ==================== BATCH SLIP SCAN CONFIG ====================

  /// GET /quality/batch-slip-config?projectId=:projectId
  /// Resolved label-synonym dictionary (global + project-specific,
  /// deduped) for the on-device batch-slip OCR parser. See
  /// docs/mobile-handoff-batch-slip-scan-config.md.
  static String batchSlipConfig(int projectId) =>
      '/quality/batch-slip-config?projectId=$projectId';

  // ==================== SNAG / DESNAG ENDPOINTS ====================
  // Process-step/round/unit-workspace module at /snag/.... Verified directly
  // against backend/src/snag/snag.controller.ts. The older flat punch-list
  // at /quality/:projectId/snags was removed from the app in favour of this
  // module plus Quality Site Observations for general defects.

  /// GET /snag/:projectId/config/process-steps
  static String snagProcessSteps(int projectId) =>
      '/snag/$projectId/config/process-steps';

  /// GET /snag/:projectId/units
  static String snagUnits(int projectId) => '/snag/$projectId/units';

  /// POST /snag/:projectId/lists — body { qualityUnitId, epsNodeId? }
  static String snagLists(int projectId) => '/snag/$projectId/lists';

  /// GET /snag/:projectId/lists/:listId
  static String snagListDetail(int projectId, int listId) =>
      '/snag/$projectId/lists/$listId';

  /// POST /snag/:projectId/lists/:listId/common-checklist
  static String snagCommonChecklist(int projectId, int listId) =>
      '/snag/$projectId/lists/$listId/common-checklist';

  /// POST /snag/:projectId/lists/:listId/rounds/:roundNumber/items
  static String snagItems(int projectId, int listId, int roundNumber) =>
      '/snag/$projectId/lists/$listId/rounds/$roundNumber/items';

  /// POST /snag/:projectId/lists/:listId/rounds/:roundNumber/items/bulk-rectify
  static String snagBulkRectify(int projectId, int listId, int roundNumber) =>
      '/snag/$projectId/lists/$listId/rounds/$roundNumber/items/bulk-rectify';

  /// POST /snag/:projectId/lists/:listId/rounds/:roundNumber/items/bulk-close
  static String snagBulkClose(int projectId, int listId, int roundNumber) =>
      '/snag/$projectId/lists/$listId/rounds/$roundNumber/items/bulk-close';

  /// POST /snag/:projectId/items/:itemId/rectify
  static String snagItemRectify(int projectId, int itemId) =>
      '/snag/$projectId/items/$itemId/rectify';

  /// POST /snag/:projectId/items/:itemId/close
  static String snagItemClose(int projectId, int itemId) =>
      '/snag/$projectId/items/$itemId/close';

  /// POST /snag/:projectId/items/:itemId/hold
  static String snagItemHold(int projectId, int itemId) =>
      '/snag/$projectId/items/$itemId/hold';

  /// DELETE /snag/:projectId/items/:itemId
  static String snagItemDelete(int projectId, int itemId) =>
      '/snag/$projectId/items/$itemId';

  /// POST /snag/:projectId/rounds/:roundId/submit-snag
  static String snagSubmitSnagPhase(int projectId, int roundId) =>
      '/snag/$projectId/rounds/$roundId/submit-snag';

  /// POST /snag/:projectId/rounds/:roundId/submit-release
  static String snagSubmitRelease(int projectId, int roundId) =>
      '/snag/$projectId/rounds/$roundId/submit-release';

  /// POST /snag/:projectId/approvals/:approvalId/advance — body { action, comments? }
  static String snagAdvanceApproval(int projectId, int approvalId) =>
      '/snag/$projectId/approvals/$approvalId/advance';

  /// GET /snag/:projectId/analytics
  static String snagAnalytics(int projectId) => '/snag/$projectId/analytics';

  /// GET /snag/:projectId/vendors — contractor/vendor options for the Raise
  /// Snag Point form, per the August 2026 vendor handoff update.
  static String snagVendors(int projectId) => '/snag/$projectId/vendors';

  /// POST /snag/:projectId/lists/:listId/reset-ready — Checker reverts a
  /// ready-for-snag unit (with zero raised points) back to unready.
  static String snagResetReady(int projectId, int listId) =>
      '/snag/$projectId/lists/$listId/reset-ready';

  /// POST /snag/:projectId/lists/:listId/mark-current-round-ready — Maker
  /// starts the next configured snag cycle once the list is `released`
  /// (i.e. the current cycle was finally closed but more cycles remain).
  /// Distinct from [snagLists] (`POST .../lists`), which is *only* for a
  /// unit's very first readiness when no list exists yet — verified against
  /// `snag.controller.ts:markCurrentRoundReady` per the July 2026 handoff.
  static String snagMarkCurrentRoundReady(int projectId, int listId) =>
      '/snag/$projectId/lists/$listId/mark-current-round-ready';

  /// POST /snag/:projectId/rounds/:roundId/levels/:levelOrder/close — closes
  /// the active verifier level for a round, signed. Handles both an
  /// intermediate level (advances to the next configured verifier level in
  /// the same round) and the final level (closes the whole snag stage) —
  /// the response's `canFinalCloseStage` tells the caller which one just
  /// happened. Replaces the release-strategy `.../approvals/:id/advance`
  /// endpoint for snag verifier sign-off per the multi-level handoff.
  static String snagCloseVerifierLevel(int projectId, int roundId, int levelOrder) =>
      '/snag/$projectId/rounds/$roundId/levels/$levelOrder/close';

  /// POST /snag/:projectId/items/:itemId/reject-rectification
  static String snagRejectRectification(int projectId, int itemId) =>
      '/snag/$projectId/items/$itemId/reject-rectification';

  /// POST /snag/:projectId/rounds/:roundId/final-closure
  static String snagFinalClosure(int projectId, int roundId) =>
      '/snag/$projectId/rounds/$roundId/final-closure';

  /// GET /snag/:projectId/lists/:listId/rounds/:roundNumber/status-report.pdf
  static String snagStatusReportPdf(int projectId, int listId, int roundNumber) =>
      '/snag/$projectId/lists/$listId/rounds/$roundNumber/status-report.pdf';

  /// POST /snag/:projectId/rounds/:roundId/admin-reset-to-unready — body
  /// { reason }. Admin-only (backend also enforces this server-side
  /// regardless of the `QUALITY.SNAG.DELETE` grant, per
  /// `snag.service.ts:adminResetRoundToUnready`): deletes every point,
  /// photo, release approval, and level closure for the round and rolls the
  /// stage back to unready (or deletes the whole list if it's round 1).
  static String snagAdminResetToUnready(int projectId, int roundId) =>
      '/snag/$projectId/rounds/$roundId/admin-reset-to-unready';

  // ==================== EHS INCIDENT ENDPOINTS ====================

  /// GET /ehs/:projectId/incidents
  /// Returns all EHS incidents reported for the given project.
  static String ehsIncidents(int projectId) => '/ehs/$projectId/incidents';

  /// POST /ehs/:projectId/incidents
  /// Creates a new EHS incident report (near-miss, first aid, LTI, etc.).
  static String createEhsIncident(int projectId) =>
      '/ehs/$projectId/incidents';

  // ==================== EHS DASHBOARD ENDPOINTS ====================

  /// GET /ehs/:projectId/summary — KPI summary
  static String ehsSummary(int projectId) => '/ehs/$projectId/summary';

  /// GET /ehs/:projectId/performance
  static String ehsPerformance(int projectId) => '/ehs/$projectId/performance';

  /// GET/POST /ehs/:projectId/manhours
  static String ehsManhours(int projectId) => '/ehs/$projectId/manhours';

  /// GET/POST /ehs/:projectId/trainings
  /// NOTE: backend route is plural ("trainings"), unlike the other EHS
  /// dashboard sub-resources — verified against EhsController routes.
  static String ehsTraining(int projectId) => '/ehs/$projectId/trainings';

  /// GET/POST/PUT /ehs/:projectId/legal
  static String ehsLegal(int projectId) => '/ehs/$projectId/legal';

  /// PUT /ehs/legal/:id (backend item routes are not project-prefixed).
  static String ehsLegalItem(int projectId, int itemId) => '/ehs/legal/$itemId';

  /// Generic EHS register routes (see EhsController):
  /// GET/POST `/ehs/:projectId/<register>`, PUT/DELETE `/ehs/<register>/:id`.
  static String ehsRegister(int projectId, String register) =>
      '/ehs/$projectId/$register';
  static String ehsRegisterItem(String register, int id) => '/ehs/$register/$id';

  /// POST /ehs/:projectId/documents (multipart: recordType, file).
  static String ehsDocuments(int projectId) => '/ehs/$projectId/documents';

  /// GET /ehs/:projectId/labor-stats?month=YYYY-MM (manhours calculation).
  static String ehsLaborStats(int projectId) => '/ehs/$projectId/labor-stats';

  /// GET/POST /ehs/:projectId/machinery
  static String ehsMachinery(int projectId) => '/ehs/$projectId/machinery';

  /// GET/POST /ehs/:projectId/vehicles
  static String ehsVehicles(int projectId) => '/ehs/$projectId/vehicles';

  // ==================== TOWER LENS / 3D PROGRESS ENDPOINTS ====================

  /// GET /planning/:projectId/tower-progress
  /// Returns per-floor aggregated progress for all towers in a project.
  /// Single optimized endpoint replacing N×3 parallel client-side calls.
  static String towerProgress(int projectId) =>
      '/planning/$projectId/tower-progress';

  /// GET /planning/:projectId/building-line-coordinates
  /// Returns the EPS node tree with coordinate polygon, UOM, and height data
  /// for each node (BLOCK / TOWER / FLOOR / UNIT / ROOM).
  /// Used by [IsometricBuildingPainter] to render real building footprints.
  static String buildingLineCoordinates(int projectId) =>
      '/planning/$projectId/building-line-coordinates';

  // ==================== DELTA SYNC ENDPOINTS ====================

  /// GET /sync/progress?projectId=X&since=ISO
  /// Returns progress entries updated after [since] for the project.
  /// [since] is nullable — omit for a full bootstrap fetch.
  static String syncProgress({required int projectId, String? since}) {
    final params =
        'projectId=$projectId${since != null ? '&since=${Uri.encodeComponent(since)}' : ''}';
    return '/sync/progress?$params';
  }

  /// GET /sync/quality?projectId=X&since=ISO
  /// Returns quality lists, activities, and site observations.
  static String syncQuality({required int projectId, String? since}) {
    final params =
        'projectId=$projectId${since != null ? '&since=${Uri.encodeComponent(since)}' : ''}';
    return '/sync/quality?$params';
  }

  /// GET /sync/ehs?projectId=X&since=ISO
  /// Returns EHS observations updated after [since].
  static String syncEhs({required int projectId, String? since}) {
    final params =
        'projectId=$projectId${since != null ? '&since=${Uri.encodeComponent(since)}' : ''}';
    return '/sync/ehs?$params';
  }
}
