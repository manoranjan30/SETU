import { Injectable, NotFoundException } from '@nestjs/common';
import { ehsExpiryStatusSql, ehsReportingDay } from './ehs-expiry-status';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Brackets,
  Repository,
  Between,
  LessThanOrEqual,
  MoreThanOrEqual,
} from 'typeorm';
import { EhsObservation } from './entities/ehs-observation.entity';
import {
  EhsIncident,
  IncidentStatus,
  IncidentType,
} from './entities/ehs-incident.entity';
import { EhsEnvironmental } from './entities/ehs-environmental.entity';
import { EhsTraining, TrainingType } from './entities/ehs-training.entity';
import { EhsProjectConfig } from './entities/ehs-project-config.entity';
import { DailyLaborPresence } from '../labor/entities/daily-labor-presence.entity';
import { EhsPerformance } from './entities/ehs-performance.entity';
import { EhsManhours } from './entities/ehs-manhours.entity';

import { EhsInspection } from './entities/ehs-inspection.entity';
import { EhsLegalRegister } from './entities/ehs-legal-register.entity';
import { EhsMachinery } from './entities/ehs-machinery.entity';
import { EhsIncidentRegister } from './entities/ehs-incident-register.entity';
import { EhsVehicle } from './entities/ehs-vehicle.entity';
import { EhsCompetency } from './entities/ehs-competency.entity';
import {
  activeComplianceRecords,
  normalizeActiveStatus,
} from './ehs-compliance.utils';

@Injectable()
export class EhsService {
  constructor(
    @InjectRepository(EhsObservation)
    private readonly observationRepo: Repository<EhsObservation>,
    @InjectRepository(EhsIncident)
    private readonly incidentRepo: Repository<EhsIncident>,
    @InjectRepository(EhsEnvironmental)
    private readonly environmentalRepo: Repository<EhsEnvironmental>,
    @InjectRepository(EhsTraining)
    private readonly trainingRepo: Repository<EhsTraining>,
    @InjectRepository(EhsProjectConfig)
    private readonly configRepo: Repository<EhsProjectConfig>,
    @InjectRepository(DailyLaborPresence)
    private readonly laborRepo: Repository<DailyLaborPresence>,
    @InjectRepository(EhsPerformance)
    private readonly performanceRepo: Repository<EhsPerformance>,
    @InjectRepository(EhsManhours)
    private readonly manhoursRepo: Repository<EhsManhours>,
    @InjectRepository(EhsInspection)
    private readonly inspectionRepo: Repository<EhsInspection>,
    @InjectRepository(EhsLegalRegister)
    private readonly legalRepo: Repository<EhsLegalRegister>,
    @InjectRepository(EhsMachinery)
    private readonly machineryRepo: Repository<EhsMachinery>,
    @InjectRepository(EhsIncidentRegister)
    private readonly incidentRegisterRepo: Repository<EhsIncidentRegister>,
    @InjectRepository(EhsVehicle)
    private readonly vehicleRepo: Repository<EhsVehicle>,
    @InjectRepository(EhsCompetency)
    private readonly competencyRepo: Repository<EhsCompetency>,
  ) {}

  private sanitizeObservationCategories(categories?: unknown): string[] {
    const values = Array.isArray(categories) ? categories : [];
    const deduped = Array.from(
      new Set(
        values
          .map((value) => String(value ?? '').trim())
          .filter(Boolean),
      ),
    );

    return deduped.length > 0
      ? deduped
      : [
          'General Safety',
          'Work at Height',
          'PPE',
          'Electrical Safety',
          'Housekeeping',
          'Fire Safety',
          'Lifting Operations',
          'Scaffolding',
          'Excavation',
          'Plant & Machinery',
        ];
  }

  private normalizeTrainingType(value: unknown): TrainingType {
    const normalized = String(value ?? '')
      .trim()
      .toUpperCase()
      .replace(/[\s-]+/g, '_');

    const legacyMap: Record<string, TrainingType> = {
      SAFETY: TrainingType.INDUCTION,
      HEALTH: TrainingType.FIRST_AID,
      ENVIRONMENT: TrainingType.SPECIALIZED,
      QUALITY: TrainingType.SPECIALIZED,
      OTHER: TrainingType.SPECIALIZED,
      TOOL_BOX_TALK: TrainingType.TBT,
      TOOLBOX_TALK: TrainingType.TBT,
      FIREDRILL: TrainingType.FIRE_DRILL,
      FIRSTAID: TrainingType.FIRST_AID,
    };

    if (normalized in TrainingType) {
      return TrainingType[normalized as keyof typeof TrainingType];
    }

    if (legacyMap[normalized]) {
      return legacyMap[normalized];
    }

    return TrainingType.INDUCTION;
  }

  async getProjectConfig(projectId: number): Promise<EhsProjectConfig> {
    let config = await this.configRepo.findOne({ where: { projectId } });
    if (!config) {
      config = this.configRepo.create({ projectId });
      await this.configRepo.save(config);
    }
    return config;
  }

  async getObservationCategories(projectId: number): Promise<string[]> {
    const config = await this.getProjectConfig(projectId);
    return this.sanitizeObservationCategories(config.observationCategories);
  }

  async updateObservationCategories(
    projectId: number,
    categories: unknown,
  ): Promise<string[]> {
    const config = await this.getProjectConfig(projectId);
    config.observationCategories =
      this.sanitizeObservationCategories(categories);
    await this.configRepo.save(config);
    return config.observationCategories;
  }

  async getSummary(projectId: number) {
    const today = new Date();
    const next30Days = new Date();
    next30Days.setDate(today.getDate() + 30);

    // 1. Manhours & Performance
    const manhoursRecords = await this.manhoursRepo.find({
      where: { projectId },
    });
    const cumulativeSafeManhours = manhoursRecords.reduce(
      (sum, rec) => sum + Number(rec.safeManhours),
      0,
    );
    const cumulativeManpower = manhoursRecords.reduce(
      (sum, rec) => sum + Number(rec.totalManpower),
      0,
    );

    // 2. Incidents Breakdown
    const incidents = await this.incidentRegisterRepo.find({
      where: { projectId },
    });
    const incidentStats = {
      total: incidents.length,
      fatal: incidents.filter((i) => i.incidentType === 'Fatal').length,
      major: incidents.filter((i) => i.incidentType === 'Major').length,
      minor: incidents.filter((i) => i.incidentType === 'Minor').length,
      firstAid: incidents.filter((i) => i.incidentType === 'First Aid').length,
      nearMiss: incidents.filter((i) => i.incidentType === 'Near Miss').length,
      dangerous: incidents.filter(
        (i) => i.incidentType === 'Dangerous Occurrence',
      ).length,
    };

    // 3. Legal Compliance Alerts
    const legal = await this.getLegal(projectId);
    const legalStats = {
      total: legal.length,
      expired: legal.filter((i) => i.complianceStatus === 'Expired').length,
      expiringSoon: legal.filter((i) => i.complianceStatus === 'Expiring Soon').length,
      valid: 0,
    };
    legalStats.valid =
      legalStats.total - legalStats.expired - legalStats.expiringSoon;

    // 4. Machinery Alerts
    const allMachinery = await this.getMachinery(projectId);
    const machinery = activeComplianceRecords(allMachinery);
    const machineryStats = {
      total: machinery.length,
      expired: machinery.filter((i) => i.complianceStatus === 'Expired').length,
      expiringSoon: machinery.filter((i) => i.complianceStatus === 'Expiring Soon').length,
      valid: 0,
    };
    machineryStats.valid =
      machineryStats.total -
      machineryStats.expired -
      machineryStats.expiringSoon;

    // 5. Vehicle Alerts (Any cert expired = expired)
    const allVehicles = await this.vehicleRepo.find({ where: { projectId } });
    const vehicles = activeComplianceRecords(allVehicles);
    let vehicleExpired = 0;
    let vehicleExpiringSoon = 0;
    vehicles.forEach((v) => {
      const certs = [
        v.fitnessCertDateNotApplicable ? null : v.fitnessCertDate,
        v.insuranceDateNotApplicable ? null : v.insuranceDate,
        v.pollutionDateNotApplicable ? null : v.pollutionDate,
      ].map((d) => (d ? new Date(d) : null));
      if (certs.some((d) => d && d < today)) {
        vehicleExpired++;
      } else if (certs.some((d) => d && d <= next30Days)) {
        vehicleExpiringSoon++;
      }
    });
    const vehicleStats = {
      total: vehicles.length,
      expired: vehicleExpired,
      expiringSoon: vehicleExpiringSoon,
      valid: vehicles.length - vehicleExpired - vehicleExpiringSoon,
    };

    // 6. Competency Alerts
    const allCompetencies = await this.competencyRepo.find({
      where: { projectId },
    });
    const competency = activeComplianceRecords(allCompetencies);
    let compExpired = 0;
    let compExpiringSoon = 0;
    competency.forEach((c) => {
      const certs = [
        c.licenseExpiry,
        c.fitnessExpiryNotApplicable ? null : c.fitnessExpiry,
      ].map((d) => (d ? new Date(d) : null));
      if (certs.some((d) => d && d < today)) {
        compExpired++;
      } else if (certs.some((d) => d && d <= next30Days)) {
        compExpiringSoon++;
      }
    });
    const competencyStats = {
      total: competency.length,
      expired: compExpired,
      expiringSoon: compExpiringSoon,
      valid: competency.length - compExpired - compExpiringSoon,
    };

    // 7. Inspections Status
    const inspections = await this.inspectionRepo.find({
      where: { projectId },
    });
    const inspectionStats = {
      total: inspections.length,
      completed: inspections.filter((i) => i.status === 'Completed').length,
      pending: inspections.filter((i) => i.status === 'Pending').length,
      overdue: inspections.filter(
        (i) =>
          i.status === 'Pending' && i.dueDate && new Date(i.dueDate) < today,
      ).length,
    };

    // 8. Training Status
    const trainings = await this.trainingRepo.find({ where: { projectId } });
    const trainingStats = {
      total: trainings.length,
      participants: trainings.reduce(
        (sum, t) => sum + Number(t.attendeeCount || 0),
        0,
      ),
    };

    return {
      cumulativeSafeManhours,
      cumulativeManpower,
      incidents: incidentStats,
      legal: legalStats,
      machinery: machineryStats,
      vehicle: vehicleStats,
      competency: competencyStats,
      inspections: inspectionStats,
      training: trainingStats,
    };
  }

  // Incidents
  async getIncidents(
    projectId: number,
    paging?: { limit?: number; offset?: number; q?: string; status?: string },
  ) {
    const query = this.incidentRepo
      .createQueryBuilder('incident')
      .where('incident.projectId = :projectId', { projectId });
    if (paging?.status && paging.status !== 'ALL') {
      query.andWhere('incident.status = :status', { status: paging.status });
    }
    const q = paging?.q?.trim().toLowerCase();
    if (q) {
      query.andWhere(
        new Brackets((qb) => {
          qb.where(
            `LOWER(COALESCE(incident.location, '') || ' ' || COALESCE(incident.description, '') || ' ' || COALESCE(incident.immediateCause, '') || ' ' || COALESCE(incident.rootCause, '') || ' ' || COALESCE(incident.correctiveActions, '') || ' ' || COALESCE(incident.preventiveActions, '')) LIKE :q`,
            { q: `%${q}%` },
          );
        }),
      );
    }
    query.orderBy('incident.incidentDate', 'DESC').addOrderBy('incident.id', 'DESC');
    const hasPaging =
      Number.isFinite(Number(paging?.limit)) ||
      Number.isFinite(Number(paging?.offset));
    const limit = Math.min(100, Math.max(1, Number(paging?.limit) || 25));
    const offset = Math.max(0, Number(paging?.offset) || 0);
    if (!hasPaging) return query.getMany();
    const [data, total] = await query.skip(offset).take(limit).getManyAndCount();
    return {
      data,
      total,
      limit,
      offset,
      hasMore: offset + data.length < total,
    };
  }

  async createIncident(data: any) {
    const incident = this.incidentRepo.create(data);
    return this.incidentRepo.save(incident);
  }

  // Environmental
  async getEnvironmentalLogs(projectId: number) {
    return this.environmentalRepo.find({
      where: { projectId },
      order: { date: 'DESC' },
    });
  }

  async createEnvironmentalLog(data: any) {
    const log = this.environmentalRepo.create(data);
    return this.environmentalRepo.save(log);
  }

  // Trends (Simple 12 months)
  async getTrends(projectId: number) {
    const twelveMonthsAgo = new Date();
    twelveMonthsAgo.setFullYear(twelveMonthsAgo.getFullYear() - 1);

    const incidents = await this.incidentRepo.find({
      where: {
        projectId,
        incidentDate: MoreThanOrEqual(
          twelveMonthsAgo.toISOString().split('T')[0],
        ),
      },
    });

    const observations = await this.observationRepo.find({
      where: {
        projectId,
        createdAt: MoreThanOrEqual(twelveMonthsAgo),
      },
    });

    // Grouping logic would go here for charts
    return {
      incidents,
      observations,
    };
  }

  // Performance
  async getPerformance(projectId: number) {
    return this.performanceRepo.find({
      where: { projectId },
      order: { month: 'DESC' },
    });
  }

  async savePerformance(projectId: number, data: any) {
    const existing = await this.performanceRepo.findOne({
      where: { projectId, month: data.month },
    });

    if (existing) {
      await this.performanceRepo.update(existing.id, data);
      return this.performanceRepo.findOne({ where: { id: existing.id } });
    } else {
      const perf = this.performanceRepo.create({ ...data, projectId });
      return this.performanceRepo.save(perf);
    }
  }

  // Manhours
  async getManhours(projectId: number) {
    return this.manhoursRepo.find({
      where: { projectId },
      order: { month: 'DESC' },
    });
  }

  async saveManhours(projectId: number, data: any) {
    const existing = await this.manhoursRepo.findOne({
      where: { projectId, month: data.month },
    });

    if (existing) {
      await this.manhoursRepo.update(existing.id, { ...data, projectId });
      return this.manhoursRepo.findOne({ where: { id: existing.id } });
    } else {
      const record = this.manhoursRepo.create({ ...data, projectId });
      return this.manhoursRepo.save(record);
    }
  }

  async updateManhours(id: number, data: any) {
    await this.manhoursRepo.update(id, data);
    return this.manhoursRepo.findOne({ where: { id } });
  }

  async deleteManhours(id: number) {
    return this.manhoursRepo.delete(id);
  }

  async getMonthlyLaborStats(projectId: number, month: string) {
    const startDate = `${month}-01`;
    const d = new Date(startDate);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    // Last day of month logic
    const endDate = new Date(y, m, 0).toISOString().split('T')[0];

    const monthlyLabor = await this.laborRepo.find({
      where: {
        projectId,
        date: Between(startDate, endDate),
      },
    });

    const totalWorkerManDays = monthlyLabor.reduce(
      (sum, rec) => sum + Number(rec.count),
      0,
    );
    const uniqueDays = new Set(
      monthlyLabor.filter((r) => Number(r.count) > 0).map((r) => r.date),
    ).size;

    return {
      totalWorkerManDays,
      workingDays: uniqueDays,
    };
  }

  // Inspections
  async getInspections(projectId: number) {
    return this.inspectionRepo.find({
      where: { projectId },
      order: { dueDate: 'DESC' },
    });
  }

  async createInspection(data: any) {
    const inspection = this.inspectionRepo.create(data);
    return this.inspectionRepo.save(inspection);
  }

  async updateInspection(id: number, data: any) {
    await this.inspectionRepo.update(id, data);
    return this.inspectionRepo.findOne({ where: { id } });
  }

  async deleteInspection(id: number) {
    return this.inspectionRepo.delete(id);
  }

  // Training
  async getTrainings(projectId: number) {
    return this.trainingRepo.find({
      where: { projectId },
      order: { date: 'DESC' },
    });
  }

  async createTraining(data: any) {
    const training = this.trainingRepo.create({
      ...data,
      trainingType: this.normalizeTrainingType(data.trainingType),
      attendeeCount: Number(data.attendeeCount),
      duration: Number(data.duration),
    });
    return this.trainingRepo.save(training);
  }

  async updateTraining(id: number, data: any) {
    await this.trainingRepo.update(id, {
      ...data,
      trainingType:
        data.trainingType != null
          ? this.normalizeTrainingType(data.trainingType)
          : undefined,
      attendeeCount:
        data.attendeeCount != null ? Number(data.attendeeCount) : undefined,
      duration: data.duration != null ? Number(data.duration) : undefined,
    });
    return this.trainingRepo.findOne({ where: { id } });
  }

  async deleteTraining(id: number) {
    return this.trainingRepo.delete(id);
  }

  // Legal Compliance
  async getLegal(projectId: number) {
    const { raw, entities } = await this.legalRepo.createQueryBuilder('record')
      .addSelect(ehsExpiryStatusSql('record', false), 'compliance_status')
      .where('record.projectId = :projectId', { projectId })
      .setParameter('ehsAsOf', ehsReportingDay(new Date()))
      .orderBy('record.expiryDate', 'ASC').getRawAndEntities();
    return entities.map((item, index) => ({ ...item, complianceStatus: raw[index].compliance_status }));
  }

  async createLegal(data: any) {
    const legal = this.legalRepo.create(this.normalizeLegalPayload(data));
    return this.legalRepo.save(legal);
  }

  async updateLegal(id: number, data: any) {
    await this.legalRepo.update(id, this.normalizeLegalPayload(data));
    return this.legalRepo.findOne({ where: { id } });
  }

  async deleteLegal(id: number) {
    return this.legalRepo.delete(id);
  }

  // Machinery
  async getMachinery(projectId: number) {
    const { raw, entities } = await this.machineryRepo.createQueryBuilder('record')
      .addSelect(ehsExpiryStatusSql('record', true), 'compliance_status')
      .where('record.projectId = :projectId', { projectId })
      .setParameter('ehsAsOf', ehsReportingDay(new Date()))
      .orderBy('record.expiryDate', 'ASC').getRawAndEntities();
    return entities.map((item, index) => ({ ...item, complianceStatus: raw[index].compliance_status }));
  }
  async createMachinery(data: any) {
    const normalized = this.normalizeMachineryPayload(data);
    const item = this.machineryRepo.create({
      ...normalized,
      isActive: normalizeActiveStatus(normalized.isActive),
    });
    return this.machineryRepo.save(item);
  }
  async updateMachinery(id: number, data: any) {
    const normalized = this.normalizeMachineryPayload(data);
    await this.machineryRepo.update(id, {
      ...normalized,
      ...(normalized.isActive !== undefined
        ? { isActive: normalizeActiveStatus(normalized.isActive) }
        : {}),
    });
    return this.machineryRepo.findOne({ where: { id } });
  }
  async deleteMachinery(id: number) {
    return this.machineryRepo.delete(id);
  }

  // Incidents Register
  async getIncidentsRegister(projectId: number) {
    return this.incidentRegisterRepo.find({
      where: { projectId },
      order: { date: 'DESC' },
    });
  }
  async createIncidentRegister(data: any) {
    const item = this.incidentRegisterRepo.create(data);
    return this.incidentRegisterRepo.save(item);
  }
  async updateIncidentRegister(id: number, data: any) {
    await this.incidentRegisterRepo.update(id, data);
    return this.incidentRegisterRepo.findOne({ where: { id } });
  }
  async deleteIncidentRegister(id: number) {
    return this.incidentRegisterRepo.delete(id);
  }

  // Vehicles
  async getVehicles(projectId: number) {
    return this.vehicleRepo.find({ where: { projectId } });
  }
  async createVehicle(data: any) {
    const normalized = this.normalizeVehiclePayload(data);
    const item = this.vehicleRepo.create({
      ...normalized,
      isActive: normalizeActiveStatus(normalized.isActive),
    });
    return this.vehicleRepo.save(item);
  }
  async updateVehicle(id: number, data: any) {
    const normalized = this.normalizeVehiclePayload(data);
    await this.vehicleRepo.update(id, {
      ...normalized,
      ...(normalized.isActive !== undefined
        ? { isActive: normalizeActiveStatus(normalized.isActive) }
        : {}),
    });
    return this.vehicleRepo.findOne({ where: { id } });
  }
  async deleteVehicle(id: number) {
    return this.vehicleRepo.delete(id);
  }

  // Competency
  async getCompetencies(projectId: number) {
    return this.competencyRepo.find({ where: { projectId } });
  }
  async createCompetency(data: any) {
    const normalized = this.normalizeCompetencyPayload(data);
    const item = this.competencyRepo.create({
      ...normalized,
      isActive: normalizeActiveStatus(normalized.isActive),
    });
    return this.competencyRepo.save(item);
  }
  async updateCompetency(id: number, data: any) {
    const normalized = this.normalizeCompetencyPayload(data);
    await this.competencyRepo.update(id, {
      ...normalized,
      ...(normalized.isActive !== undefined
        ? { isActive: normalizeActiveStatus(normalized.isActive) }
        : {}),
    });
    return this.competencyRepo.findOne({ where: { id } });
  }
  async deleteCompetency(id: number) {
    return this.competencyRepo.delete(id);
  }

  private normalizeEhsDocumentPayload(data: any) {
    const normalized = { ...data };
    for (const field of [
      'documentUrl',
      'documentOriginalName',
      'documentMimeType',
      'documentNumber',
    ]) {
      if (normalized[field] !== undefined) {
        normalized[field] =
          typeof normalized[field] === 'string'
            ? normalized[field].trim() || null
            : normalized[field] ?? null;
      }
    }
    if (normalized.documentSize !== undefined) {
      const size = Number(normalized.documentSize);
      normalized.documentSize = Number.isFinite(size) && size > 0 ? size : null;
    }
    return normalized;
  }

  private normalizeCompetencyPayload(data: any) {
    const normalized = this.normalizeEhsDocumentPayload(data);
    normalized.fitnessExpiryNotApplicable =
      normalized.fitnessExpiryNotApplicable === true ||
      normalized.fitnessExpiryNotApplicable === 'true';
    if (normalized.fitnessExpiryNotApplicable) {
      normalized.fitnessExpiry = null;
    }
    return normalized;
  }

  private normalizeLegalPayload(data: any) {
    return this.normalizeDateNotApplicablePayload(
      this.normalizeEhsDocumentPayload(data),
      [
        ['certifiedDate', 'certifiedDateNotApplicable'],
        ['expiryDate', 'expiryDateNotApplicable'],
      ],
    );
  }

  private normalizeMachineryPayload(data: any) {
    return this.normalizeDateNotApplicablePayload(
      this.normalizeEhsDocumentPayload(data),
      [
        ['certifiedDate', 'certifiedDateNotApplicable'],
        ['expiryDate', 'expiryDateNotApplicable'],
      ],
    );
  }

  private normalizeVehiclePayload(data: any) {
    return this.normalizeDateNotApplicablePayload(
      this.normalizeEhsDocumentPayload(data),
      [
        ['fitnessCertDate', 'fitnessCertDateNotApplicable'],
        ['insuranceDate', 'insuranceDateNotApplicable'],
        ['pollutionDate', 'pollutionDateNotApplicable'],
      ],
    );
  }

  private normalizeDateNotApplicablePayload(
    data: any,
    fields: Array<[string, string]>,
  ) {
    const normalized = { ...data };
    for (const [dateField, flagField] of fields) {
      normalized[flagField] =
        normalized[flagField] === true || normalized[flagField] === 'true';
      if (normalized[flagField]) {
        normalized[dateField] = null;
      }
    }
    return normalized;
  }
}
