export const TEMP_USER_ASSIGNABLE_PERMISSIONS = {
  ACCESS: [
    { key: "EPS.NODE.READ", label: "See Assigned Projects" },
  ],
  QUALITY: [
    { key: "QUALITY.DASHBOARD.READ", label: "Open Quality Workspace" },
    { key: "QUALITY.ACTIVITYLIST.READ", label: "View Activity Lists" },
    { key: "QUALITY.ACTIVITY.READ", label: "View Activity Details" },
    { key: "QUALITY.INSPECTION.RAISE", label: "Raise RFI" },
    { key: "QUALITY.INSPECTION.READ", label: "View RFIs" },
    { key: "QUALITY.INSPECTION.APPROVE", label: "Approve RFI via Release Strategy" },
    { key: "QUALITY.OBSERVATION.CREATE", label: "Raise Checklist Observations" },
    { key: "QUALITY.OBSERVATION.RESOLVE", label: "Submit QC Rectification" },
    { key: "QUALITY.SITE_OBS.READ", label: "View Observations" },
    { key: "QUALITY.SITE_OBS.RECTIFY", label: "Submit Rectification" },
    { key: "QUALITY.DOCUMENT.MANAGE", label: "Upload Evidence Photos" },
    { key: "QUALITY.CHECKLIST.CREATE", label: "Fill Checklists" },
  ],
  PROGRESS: [
    { key: "EXECUTION.ENTRY.READ", label: "View Progress Workspace" },
    { key: "EXECUTION.ENTRY.CREATE", label: "Submit Progress Entry" },
    { key: "EXECUTION.MICRO.CREATE", label: "Submit Micro Progress" },
    { key: "PROGRESS.DASHBOARD.READ", label: "View Progress Dashboard" },
  ],
  SNAG: [
    { key: "QUALITY.SNAG.READ", label: "View Snag and De-snag Queue" },
    { key: "QUALITY.SNAG.CREATE", label: "Mark Unit Ready for Snagging" },
    { key: "QUALITY.SNAG.UPDATE", label: "Mark Snag Points Rectified" },
    { key: "QUALITY.SNAG.APPROVE", label: "Raise and Verify Snags as Assigned Checker" },
  ],
  FINISHING: [
    { key: "EXECUTION.FINISHING.READ", label: "View Assigned Finishing Activities" },
    { key: "EXECUTION.FINISHING.UPDATE", label: "Update Assigned Finishing Progress" },
    { key: "EXECUTION.FINISHING.SCHEDULE", label: "Update Assigned Finishing Target Dates" },
  ],
};
