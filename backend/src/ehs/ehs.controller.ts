import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Body,
  Param,
  Put,
  Delete,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  Request,
  Optional,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { extname, resolve } from 'path';
import { EhsService } from './ehs.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RedisCacheService } from '../common/cache/redis-cache.service';
import { Permissions } from '../auth/permissions.decorator';

const ehsUploadRoot = resolve(
  process.env.UPLOAD_DIR || resolve(process.cwd(), 'uploads'),
  'ehs',
);

const normalizeEhsDocumentType = (value: string) => {
  const normalized = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '');
  return ['legal', 'machinery', 'competency', 'vehicle'].includes(normalized)
    ? normalized
    : 'general';
};

const ehsDocumentUploadOptions = {
  storage: diskStorage({
    destination: (req, _file, callback) => {
      const projectId = String(req?.params?.projectId || 'unknown').replace(
        /[^0-9]+/g,
        '',
      );
      const recordType = normalizeEhsDocumentType(req?.body?.recordType);
      const destination = resolve(
        ehsUploadRoot,
        recordType,
        projectId || 'unknown',
      );
      mkdirSync(destination, { recursive: true });
      callback(null, destination);
    },
    filename: (_req, file, callback) => {
      const safeBase = file.originalname
        .replace(extname(file.originalname), '')
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .slice(0, 80);
      callback(null, `${randomUUID()}-${safeBase || 'document'}${extname(file.originalname).toLowerCase()}`);
    },
  }),
  fileFilter: (_req: any, file: Express.Multer.File, callback: any) => {
    const ext = extname(file.originalname).toLowerCase();
    const allowedExts = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp']);
    const allowedMimes = new Set([
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
    ]);
    if (!allowedExts.has(ext) || !allowedMimes.has(file.mimetype.toLowerCase())) {
      return callback(
        new BadRequestException('Only PDF, JPG, PNG, and WEBP documents are allowed.'),
        false,
      );
    }
    callback(null, true);
  },
  limits: { fileSize: 10 * 1024 * 1024 },
};

@Controller('ehs')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class EhsController {
  constructor(private readonly ehsService: EhsService, @Optional() private readonly cache?: RedisCacheService) {}

  @Get(':projectId/summary')
  @Permissions('EHS.DASHBOARD.READ')
  async getSummary(@Param('projectId') projectId: number) {
    const load = () => this.ehsService.getSummary(projectId);
    return this.cache?.read('ehs', 'summary', [projectId, Math.floor(Date.now() / 10000)], 10, load) ?? load();
  }

  @Get(':projectId/incidents')
  @Permissions('EHS.INCIDENT.READ')
  async getIncidents(
    @Param('projectId') projectId: number,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('q') q?: string,
    @Query('status') status?: string,
  ) {
    return this.ehsService.getIncidents(projectId, {
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
      q,
      status,
    });
  }

  @Post(':projectId/incidents')
  @Permissions('EHS.INCIDENT.CREATE')
  async createIncident(
    @Param('projectId') projectId: number,
    @Body() data: any,
    @Request() req,
  ) {
    return this.ehsService.createIncident({
      ...data,
      projectId,
      reportedById: req.user.id,
    });
  }

  @Get(':projectId/environmental')
  @Permissions('EHS.ENVIRONMENTAL.READ')
  async getEnvironmental(@Param('projectId') projectId: number) {
    return this.ehsService.getEnvironmentalLogs(projectId);
  }

  @Post(':projectId/environmental')
  @Permissions('EHS.ENVIRONMENTAL.CREATE')
  async createEnvironmental(
    @Param('projectId') projectId: number,
    @Body() data: any,
    @Request() req,
  ) {
    return this.ehsService.createEnvironmentalLog({
      ...data,
      projectId,
      createdById: req.user.id,
    });
  }

  @Get(':projectId/trends')
  @Permissions('EHS.DASHBOARD.READ')
  async getTrends(@Param('projectId') projectId: number) {
    return this.ehsService.getTrends(projectId);
  }

  @Get(':projectId/config')
  @Permissions('EHS.SITE_OBS.READ')
  async getProjectConfig(@Param('projectId') projectId: number) {
    const config = await this.ehsService.getProjectConfig(projectId);
    return {
      ...config,
      observationCategories:
        await this.ehsService.getObservationCategories(projectId),
    };
  }

  @Put(':projectId/config/observation-categories')
  @Permissions('EHS.SITE_OBS.CREATE')
  async updateObservationCategories(
    @Param('projectId') projectId: number,
    @Body('categories') categories: string[],
  ) {
    return {
      observationCategories: await this.ehsService.updateObservationCategories(
        projectId,
        categories,
      ),
    };
  }

  @Get(':projectId/performance')
  @Permissions('EHS.PERFORMANCE.MANAGE')
  async getPerformance(@Param('projectId') projectId: number) {
    return this.ehsService.getPerformance(projectId);
  }

  @Post(':projectId/performance')
  @Permissions('EHS.PERFORMANCE.MANAGE')
  async savePerformance(
    @Param('projectId') projectId: number,
    @Body() data: any,
  ) {
    return this.ehsService.savePerformance(projectId, data);
  }

  @Get(':projectId/manhours')
  @Permissions('EHS.MANHOUR.READ')
  async getManhours(@Param('projectId') projectId: number) {
    return this.ehsService.getManhours(projectId);
  }

  @Post(':projectId/manhours')
  @Permissions('EHS.MANHOUR.CREATE')
  async saveManhours(@Param('projectId') projectId: number, @Body() data: any) {
    return this.ehsService.saveManhours(projectId, data);
  }

  @Put('manhours/:id')
  @Permissions('EHS.MANHOUR.UPDATE')
  async updateManhours(@Param('id') id: number, @Body() data: any) {
    return this.ehsService.updateManhours(id, data);
  }

  @Delete('manhours/:id')
  @Permissions('EHS.MANHOUR.DELETE')
  async deleteManhours(@Param('id') id: number) {
    return this.ehsService.deleteManhours(id);
  }

  @Get(':projectId/labor-stats')
  @Permissions('EHS.MANHOUR.READ')
  async getLaborStats(
    @Param('projectId') projectId: number,
    @Query('month') month: string,
  ) {
    return this.ehsService.getMonthlyLaborStats(projectId, month);
  }

  // Inspections
  @Get(':projectId/inspections')
  @Permissions('EHS.INSPECTION.READ')
  async getInspections(@Param('projectId') projectId: number) {
    return this.ehsService.getInspections(projectId);
  }

  @Post(':projectId/inspections')
  @Permissions('EHS.INSPECTION.CREATE')
  async createInspection(
    @Param('projectId') projectId: number,
    @Body() data: any,
  ) {
    return this.ehsService.createInspection({ ...data, projectId });
  }

  @Put('inspections/:id')
  @Permissions('EHS.INSPECTION.UPDATE')
  async updateInspection(@Param('id') id: number, @Body() data: any) {
    return this.ehsService.updateInspection(id, data);
  }

  @Delete('inspections/:id')
  @Permissions('EHS.INSPECTION.DELETE')
  async deleteInspection(@Param('id') id: number) {
    return this.ehsService.deleteInspection(id);
  }

  // Training
  @Get(':projectId/trainings')
  @Permissions('EHS.TRAINING.READ')
  async getTrainings(@Param('projectId') projectId: number) {
    return this.ehsService.getTrainings(projectId);
  }

  @Post(':projectId/trainings')
  @Permissions('EHS.TRAINING.CREATE')
  async createTraining(
    @Param('projectId') projectId: number,
    @Body() data: any,
    @Request() req,
  ) {
    return this.ehsService.createTraining({
      ...data,
      projectId,
      createdById: req.user.id,
    });
  }

  @Put('trainings/:id')
  @Permissions('EHS.TRAINING.UPDATE')
  async updateTraining(@Param('id') id: number, @Body() data: any) {
    return this.ehsService.updateTraining(id, data);
  }

  @Delete('trainings/:id')
  @Permissions('EHS.TRAINING.DELETE')
  async deleteTraining(@Param('id') id: number) {
    return this.ehsService.deleteTraining(id);
  }

  @Post(':projectId/documents')
  @Permissions(
    'EHS.LEGAL.MANAGE',
    'EHS.MACHINERY.MANAGE',
    'EHS.COMPETENCY.MANAGE',
    'EHS.VEHICLE.MANAGE',
  )
  @UseInterceptors(FileInterceptor('file', ehsDocumentUploadOptions))
  async uploadDocument(
    @Param('projectId') projectId: number,
    @Body('recordType') recordType: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException('Select a PDF or image document to upload.');
    }
    const type = normalizeEhsDocumentType(recordType);
    return {
      documentUrl: `/uploads/ehs/${type}/${projectId}/${file.filename}`,
      documentOriginalName: file.originalname,
      documentMimeType: file.mimetype,
      documentSize: file.size,
    };
  }

  // Legal Compliance
  @Get(':projectId/legal')
  @Permissions('EHS.LEGAL.READ')
  async getLegal(@Param('projectId') projectId: number) {
    return this.ehsService.getLegal(projectId);
  }

  @Post(':projectId/legal')
  @Permissions('EHS.LEGAL.MANAGE')
  async createLegal(@Param('projectId') projectId: number, @Body() data: any) {
    return this.ehsService.createLegal({ ...data, projectId });
  }

  @Put('legal/:id')
  @Permissions('EHS.LEGAL.MANAGE')
  async updateLegal(@Param('id') id: number, @Body() data: any) {
    return this.ehsService.updateLegal(id, data);
  }

  @Delete('legal/:id')
  @Permissions('EHS.LEGAL.MANAGE')
  async deleteLegal(@Param('id') id: number) {
    return this.ehsService.deleteLegal(id);
  }

  // Machinery
  @Get(':projectId/machinery')
  @Permissions('EHS.MACHINERY.MANAGE')
  async getMachinery(@Param('projectId') projectId: number) {
    return this.ehsService.getMachinery(projectId);
  }

  @Post(':projectId/machinery')
  @Permissions('EHS.MACHINERY.MANAGE')
  async createMachinery(
    @Param('projectId') projectId: number,
    @Body() data: any,
  ) {
    return this.ehsService.createMachinery({ ...data, projectId });
  }

  @Put('machinery/:id')
  @Permissions('EHS.MACHINERY.MANAGE')
  async updateMachinery(@Param('id') id: number, @Body() data: any) {
    return this.ehsService.updateMachinery(id, data);
  }

  @Delete('machinery/:id')
  @Permissions('EHS.MACHINERY.MANAGE')
  async deleteMachinery(@Param('id') id: number) {
    return this.ehsService.deleteMachinery(id);
  }

  // Incidents Register
  @Get(':projectId/incidents-register')
  @Permissions('EHS.INCIDENTREGISTER.MANAGE')
  async getIncidentsRegister(@Param('projectId') projectId: number) {
    return this.ehsService.getIncidentsRegister(projectId);
  }

  @Post(':projectId/incidents-register')
  @Permissions('EHS.INCIDENTREGISTER.MANAGE')
  async createIncidentRegister(
    @Param('projectId') projectId: number,
    @Body() data: any,
  ) {
    return this.ehsService.createIncidentRegister({ ...data, projectId });
  }

  @Put('incidents-register/:id')
  @Permissions('EHS.INCIDENTREGISTER.MANAGE')
  async updateIncidentRegister(@Param('id') id: number, @Body() data: any) {
    return this.ehsService.updateIncidentRegister(id, data);
  }

  @Delete('incidents-register/:id')
  @Permissions('EHS.INCIDENTREGISTER.MANAGE')
  async deleteIncidentRegister(@Param('id') id: number) {
    return this.ehsService.deleteIncidentRegister(id);
  }

  // Vehicles
  @Get(':projectId/vehicles')
  @Permissions('EHS.VEHICLE.MANAGE')
  async getVehicles(@Param('projectId') projectId: number) {
    return this.ehsService.getVehicles(projectId);
  }

  @Post(':projectId/vehicles')
  @Permissions('EHS.VEHICLE.MANAGE')
  async createVehicle(
    @Param('projectId') projectId: number,
    @Body() data: any,
  ) {
    return this.ehsService.createVehicle({ ...data, projectId });
  }

  @Put('vehicles/:id')
  @Permissions('EHS.VEHICLE.MANAGE')
  async updateVehicle(@Param('id') id: number, @Body() data: any) {
    return this.ehsService.updateVehicle(id, data);
  }

  @Delete('vehicles/:id')
  @Permissions('EHS.VEHICLE.MANAGE')
  async deleteVehicle(@Param('id') id: number) {
    return this.ehsService.deleteVehicle(id);
  }

  // Competency
  @Get(':projectId/competencies')
  @Permissions('EHS.COMPETENCY.MANAGE')
  async getCompetencies(@Param('projectId') projectId: number) {
    return this.ehsService.getCompetencies(projectId);
  }

  @Post(':projectId/competencies')
  @Permissions('EHS.COMPETENCY.MANAGE')
  async createCompetency(
    @Param('projectId') projectId: number,
    @Body() data: any,
  ) {
    return this.ehsService.createCompetency({ ...data, projectId });
  }

  @Put('competencies/:id')
  @Permissions('EHS.COMPETENCY.MANAGE')
  async updateCompetency(@Param('id') id: number, @Body() data: any) {
    return this.ehsService.updateCompetency(id, data);
  }

  @Delete('competencies/:id')
  @Permissions('EHS.COMPETENCY.MANAGE')
  async deleteCompetency(@Param('id') id: number) {
    return this.ehsService.deleteCompetency(id);
  }
}
