import { EhsObservation } from '../ehs/entities/ehs-observation.entity';
import { EhsIncidentRegister } from '../ehs/entities/ehs-incident-register.entity';
import { EhsManhours } from '../ehs/entities/ehs-manhours.entity';
import { EhsInspection } from '../ehs/entities/ehs-inspection.entity';
import { EhsTraining } from '../ehs/entities/ehs-training.entity';
import { EhsLegalRegister } from '../ehs/entities/ehs-legal-register.entity';
import { EhsMachinery } from '../ehs/entities/ehs-machinery.entity';
import { EhsVehicle } from '../ehs/entities/ehs-vehicle.entity';
import { EhsCompetency } from '../ehs/entities/ehs-competency.entity';
import { EhsPerformance } from '../ehs/entities/ehs-performance.entity';
import { QualityInspection } from '../quality/entities/quality-inspection.entity';
import { SiteObservation } from '../quality/entities/site-observation.entity';
import { QualityObservationNcr } from '../quality/entities/quality-observation-ncr.entity';
import { QualityCubeTestRegister } from '../quality/entities/quality-cube-test-register.entity';
import { SnagItem } from '../snag/entities/snag-item.entity';
import { QualityMaterialTest } from '../quality/entities/quality-material-test.entity';
import { QualityAudit } from '../quality/entities/quality-audit.entity';

type Register = 'ehs' | 'quality';
type Column = [label: string, field: string, kind?: 'number' | 'date'];
type Report = {
  module: Register;
  title: string;
  permission: string;
  entity: new () => object;
  date: string;
  dateLabel: string;
  columns: Column[];
  joins?: Record<string, string>;
  where?: string;
};

const observationColumns: Column[] = [
  ['Reference', 'id'], ['Raised', 'createdAt', 'date'], ['Location', 'locationLabel'],
  ['Category', 'category'], ['Severity', 'severity'], ['Description', 'description'],
  ['Status', 'status'], ['Target', 'targetDate', 'date'], ['Closed', 'closedAt', 'date'],
];

export const registerReports: Record<string, Report> = {
  'ehs-observations': {
    module: 'ehs', title: 'Site Observations', permission: 'EHS.SITE_OBS.READ',
    entity: EhsObservation, date: 'createdAt', dateLabel: 'Raised date', columns: observationColumns,
  },
  'ehs-incidents': {
    module: 'ehs', title: 'Incident Register', permission: 'EHS.INCIDENTREGISTER.MANAGE',
    entity: EhsIncidentRegister, date: 'date', dateLabel: 'Incident date',
    columns: [['Reference', 'id'], ['Date', 'date', 'date'], ['Month', 'month'], ['Category', 'category'], ['Type', 'incidentType'], ['Description', 'description']],
  },
  'ehs-manhours': {
    module: 'ehs', title: 'Manhours', permission: 'EHS.MANHOUR.READ',
    entity: EhsManhours, date: 'month', dateLabel: 'Reporting month',
    columns: [['Month', 'month', 'date'], ['Staff (M)', 'staffMale', 'number'], ['Staff (F)', 'staffFemale', 'number'],
      ['Workers (M)', 'workersMale', 'number'], ['Workers (F)', 'workersFemale', 'number'], ['Working days', 'workingDays', 'number'],
      ['Total manhours', 'totalManhours', 'number'], ['LTI deductions', 'ltiDeductions', 'number'], ['Safe manhours', 'safeManhours', 'number']],
  },
  'ehs-inspections': {
    module: 'ehs', title: 'Inspections', permission: 'EHS.INSPECTION.READ',
    entity: EhsInspection, date: 'dueDate', dateLabel: 'Due date',
    columns: [['Inspection', 'inspectionName'], ['Month', 'month'], ['Due', 'dueDate', 'date'], ['Completed', 'completedDate', 'date'], ['Status', 'status'], ['Remarks', 'remarks']],
  },
  'ehs-training': {
    module: 'ehs', title: 'Training', permission: 'EHS.TRAINING.READ',
    entity: EhsTraining, date: 'date', dateLabel: 'Training date',
    columns: [['Date', 'date', 'date'], ['Type', 'trainingType'], ['Topic', 'topic'], ['Trainer', 'trainer'], ['Attendees', 'attendeeCount', 'number'], ['Duration', 'duration', 'number'], ['Status', 'status']],
  },
  'ehs-legal': {
    module: 'ehs', title: 'Legal Register', permission: 'EHS.LEGAL.READ',
    entity: EhsLegalRegister, date: 'expiryDate', dateLabel: 'Expiry date',
    columns: [['Requirement', 'requirement'], ['Document no.', 'documentNumber'], ['Responsibility', 'responsibility'], ['Certified', 'certifiedDate', 'date'], ['Expires', 'expiryDate', 'date'], ['Status', '$expiryStatus'], ['Remarks', 'remarks']],
  },
  'ehs-machinery': {
    module: 'ehs', title: 'Machinery Register', permission: 'EHS.MACHINERY.MANAGE',
    entity: EhsMachinery, date: 'expiryDate', dateLabel: 'Expiry date',
    columns: [['Equipment', 'equipmentName'], ['ID', 'idNumber'], ['Location', 'location'], ['Certified', 'certifiedDate', 'date'], ['Expires', 'expiryDate', 'date'], ['Status', '$expiryStatus'], ['Site status', '$siteStatus'], ['Remarks', 'remarks']],
  },
  'ehs-vehicles': {
    module: 'ehs', title: 'Vehicle Register', permission: 'EHS.VEHICLE.MANAGE',
    entity: EhsVehicle, date: 'insuranceDate', dateLabel: 'Insurance date',
    columns: [['Vehicle no.', 'vehicleNumber'], ['Type', 'vehicleType'], ['Fitness', 'fitnessCertDate', 'date'], ['Insurance', 'insuranceDate', 'date'], ['Pollution', 'pollutionDate', 'date'], ['Active', 'isActive'], ['Remarks', 'remarks']],
  },
  'ehs-competency': {
    module: 'ehs', title: 'Competency Register', permission: 'EHS.COMPETENCY.MANAGE',
    entity: EhsCompetency, date: 'licenseExpiry', dateLabel: 'Licence expiry',
    columns: [['Name', 'name'], ['Role', 'role'], ['Vehicle / machinery', 'vehicleMachine'], ['Licence expires', 'licenseExpiry', 'date'], ['Fitness expires', 'fitnessExpiry', 'date'], ['Active', 'isActive']],
  },
  'ehs-performance': {
    module: 'ehs', title: 'Monthly Performance', permission: 'EHS.PERFORMANCE.MANAGE',
    entity: EhsPerformance, date: 'month', dateLabel: 'Reporting month',
    columns: [['Month', 'month', 'date'], ['EHS rating', 'ehsRating', 'number'], ['Housekeeping rating', 'housekeepingRating', 'number']],
  },
  'quality-rfis': {
    module: 'quality', title: 'RFI and Inspection Register', permission: 'QUALITY.INSPECTION.READ',
    entity: QualityInspection, date: 'requestDate', dateLabel: 'Request date',
    joins: { activity: 'record.activity', location: 'record.epsNode' },
    columns: [['RFI ID', 'id', 'number'], ['Activity', 'activity.activityName'], ['Location', 'locationPath|location.name'], ['GO', 'goLabel'],
      ['Drawing', 'drawingNo'], ['Element', 'elementName'], ['Vendor', 'vendorName|contractorName'], ['Requested', 'requestDate', 'date'], ['Inspected', 'inspectionDate', 'date'], ['Status', 'status']],
  },
  'quality-observations': {
    module: 'quality', title: 'Site Observations', permission: 'QUALITY.SITE_OBS.READ',
    entity: SiteObservation, date: 'createdAt', dateLabel: 'Raised date', columns: observationColumns,
  },
  'quality-ncr': {
    module: 'quality', title: 'Non-Conformance Register', permission: 'QUALITY.NCR.READ',
    entity: QualityObservationNcr, date: 'reportedDate', dateLabel: 'Reported date',
    where: "UPPER(record.type) = 'NCR'",
    columns: [['Reference', 'id', 'number'], ['Reported', 'reportedDate', 'date'], ['Location', 'location'], ['Category', 'category'], ['Severity', 'severity'],
      ['Issue', 'issueDescription'], ['Corrective action', 'correctiveAction'], ['Target', 'targetDate', 'date'], ['Closed', 'closedDate', 'date'], ['Status', 'status']],
  },
  'quality-snags': {
    module: 'quality', title: 'Snag and De-snag Register', permission: 'QUALITY.SNAG.READ',
    entity: SnagItem, date: 'raisedAt', dateLabel: 'Raised date',
    joins: { list: 'record.snagList', round: 'record.snagRound', location: 'list.epsNode' },
    columns: [['Point ID', 'id', 'number'], ['Location', 'location.name'], ['Unit', 'list.unitLabel'], ['Stage', 'round.roundNumber', 'number'],
      ['Level', 'verifierLevelOrder', 'number'], ['Room', 'roomLabel'], ['Activity', 'trade'], ['Point', 'defectTitle'], ['Vendor', 'vendorName'],
      ['Raised', 'raisedAt', 'date'], ['Rectified', 'rectifiedAt', 'date'], ['Closed', 'closedAt', 'date'], ['Rejected', 'notSatisfactoryCount', 'number'], ['Status', 'status']],
  },
  'quality-cubes': {
    module: 'quality', title: 'Concrete Cube Tests', permission: 'QUALITY.CUBE_TEST.READ',
    entity: QualityCubeTestRegister, date: 'castDate', dateLabel: 'Cast date',
    columns: [['Cube ID', 'cubeId'], ['Location', 'locationText'], ['Grade', 'mixIdOrGrade'], ['Cast', 'castDate', 'date'], ['Due', 'dueDate', 'date'],
      ['Tested', 'testedDate', 'date'], ['Strength (MPa)', 'compressiveStrengthMpa', 'number'], ['Required (MPa)', 'requiredStrengthMpa', 'number'], ['Status', 'status']],
  },
  'quality-material-tests': {
    module: 'quality', title: 'Material Test Register', permission: 'QUALITY.TEST.READ',
    entity: QualityMaterialTest, date: 'testDate', dateLabel: 'Test date',
    columns: [['Material', 'materialName'], ['Batch', 'batchNumber'], ['Supplier', 'supplier'], ['Received', 'receivedDate', 'date'],
      ['Tested', 'testDate', 'date'], ['Test type', 'testType'], ['Result', 'result'], ['Status', 'status']],
  },
  'quality-audits': {
    module: 'quality', title: 'Audit Register', permission: 'QUALITY.AUDIT.READ',
    entity: QualityAudit, date: 'auditDate', dateLabel: 'Audit date',
    columns: [['Date', 'auditDate', 'date'], ['Type', 'auditType'], ['Auditor', 'auditorName'], ['Scope', 'scope'], ['Findings', 'findings'],
      ['Non-conformances', 'nonConformancesCount', 'number'], ['Observations', 'observationsCount', 'number'], ['Status', 'status']],
  },
};
