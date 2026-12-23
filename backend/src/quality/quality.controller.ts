import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Request,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Optional,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { QualityService } from './quality.service';
import { QualityStructureService } from './quality-structure.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RedisCacheService } from '../common/cache/redis-cache.service';
import { Permissions } from '../auth/permissions.decorator';
import { diskStorage } from 'multer';
import { extname } from 'path';

const multerOptions = {
  storage: diskStorage({
    destination: './uploads',
    filename: (req, file, cb) => {
      const randomName = Array(32)
        .fill(null)
        .map(() => Math.round(Math.random() * 16).toString(16))
        .join('');
      return cb(null, `${randomName}${extname(file.originalname)}`);
    },
  }),
};

@Controller('quality')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class QualityController {
  constructor(
    private readonly qualityService: QualityService,
    private readonly structureService: QualityStructureService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  @Get('batch-slip-config')
  @Permissions('QUALITY.BATCH_SLIP_CONFIG.READ')
  getBatchSlipConfig(@Query('projectId') projectId?: string) {
    return this.qualityService.getBatchSlipConfig(projectId);
  }

  @Get('batch-slip-config/synonyms')
  @Permissions('QUALITY.BATCH_SLIP_CONFIG.MANAGE')
  listBatchSlipSynonyms(@Query('projectId') projectId?: string) {
    return this.qualityService.listBatchSlipSynonyms(projectId);
  }

  @Post('batch-slip-config/synonyms')
  @Permissions('QUALITY.BATCH_SLIP_CONFIG.MANAGE')
  createBatchSlipSynonym(@Body() data: any, @Request() req: any) {
    return this.qualityService.createBatchSlipSynonym(
      data,
      req.user?.id ?? req.user?.userId ?? null,
    );
  }

  @Put('batch-slip-config/synonyms/:id')
  @Permissions('QUALITY.BATCH_SLIP_CONFIG.MANAGE')
  updateBatchSlipSynonym(@Param('id') id: number, @Body() data: any) {
    return this.qualityService.updateBatchSlipSynonym(Number(id), data);
  }

  @Delete('batch-slip-config/synonyms/:id')
  @Permissions('QUALITY.BATCH_SLIP_CONFIG.MANAGE')
  deleteBatchSlipSynonym(@Param('id') id: number) {
    return this.qualityService.deleteBatchSlipSynonym(Number(id));
  }

  // ... (Existing endpoints omitted for brevity, keeping all existing methods via replace_file logic) ...
  // Wait, I cannot use "..." in replacement unless I use multi_replace or target specific chunks.
  // replace_file_content replaces the whole block defined by Start/End.
  // I should use multi_replace to inject Imports, Constructor, and Endpoints separately, OR replace the whole file.
  // The file is small (150 lines). I'll replace the whole file or use chunks.
  // Using chunks is safer to avoid accidental omission.

  @Get(':projectId/summary')
  @Permissions('QUALITY.DASHBOARD.READ')
  getSummary(@Param('projectId') projectId: number) {
    const load = () => this.qualityService.getSummary(projectId);
    return this.cache?.read('quality', 'summary', projectId, 15, load) ?? load();
  }

  // Inspections
  // Inspections - MOVED TO QualityInspectionController
  // @Get(':projectId/inspections')
  // getInspections(@Param('projectId') projectId: number) {
  //   return this.qualityService.getInspections(projectId);
  // }
  // @Post('inspections')
  // createInspection(@Body() data: any) {
  //   return this.qualityService.createInspection(data);
  // }
  // @Put('inspections/:id')
  // updateInspection(@Param('id') id: number, @Body() data: any) {
  //   return this.qualityService.updateInspection(id, data);
  // }
  // @Delete('inspections/:id')
  // deleteInspection(@Param('id') id: number) {
  //   return this.qualityService.deleteInspection(id);
  // }

  // Material Tests
  @Get(':projectId/material-tests')
  @Permissions('QUALITY.TEST.READ')
  getMaterialTests(@Param('projectId') projectId: number) {
    return this.qualityService.getMaterialTests(projectId);
  }
  @Post('material-tests')
  @Permissions('QUALITY.TEST.CREATE')
  createMaterialTest(@Body() data: any) {
    return this.qualityService.createMaterialTest(data);
  }
  @Put('material-tests/:id')
  @Permissions('QUALITY.TEST.UPDATE')
  updateMaterialTest(@Param('id') id: number, @Body() data: any) {
    return this.qualityService.updateMaterialTest(id, data);
  }
  @Delete('material-tests/:id')
  @Permissions('QUALITY.TEST.DELETE')
  deleteMaterialTest(@Param('id') id: number) {
    return this.qualityService.deleteMaterialTest(id);
  }

  // Observations & NCR
  @Get(':projectId/observation-ncr')
  @Permissions('QUALITY.NCR.READ')
  getObservationNcr(@Param('projectId') projectId: number) {
    return this.qualityService.getObservationsNcr(projectId);
  }
  @Post('observation-ncr')
  @Permissions('QUALITY.NCR.CREATE')
  createObservationNcr(@Body() data: any) {
    return this.qualityService.createObservationNcr(data);
  }
  @Put('observation-ncr/:id')
  @Permissions('QUALITY.NCR.UPDATE')
  updateObservationNcr(@Param('id') id: number, @Body() data: any) {
    return this.qualityService.updateObservationNcr(id, data);
  }
  @Delete('observation-ncr/:id')
  @Permissions('QUALITY.NCR.DELETE')
  deleteObservationNcr(@Param('id') id: number) {
    return this.qualityService.deleteObservationNcr(id);
  }

  // Checklists
  @Get(':projectId/checklists')
  @Permissions('QUALITY.CHECKLIST.READ')
  getChecklists(@Param('projectId') projectId: number) {
    return this.qualityService.getChecklists(projectId);
  }
  @Post('checklists')
  @Permissions('QUALITY.CHECKLIST.CREATE')
  createChecklist(@Body() data: any) {
    return this.qualityService.createChecklist(data);
  }
  @Put('checklists/:id')
  @Permissions('QUALITY.CHECKLIST.UPDATE')
  updateChecklist(@Param('id') id: number, @Body() data: any) {
    return this.qualityService.updateChecklist(id, data);
  }
  @Delete('checklists/:id')
  @Permissions('QUALITY.CHECKLIST.DELETE')
  deleteChecklist(@Param('id') id: number) {
    return this.qualityService.deleteChecklist(id);
  }

  // Snags
  @Get(':projectId/snags')
  @Permissions('QUALITY.SNAG.READ')
  getSnags(
    @Param('projectId') projectId: number,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('q') q?: string,
    @Query('status') status?: string,
  ) {
    return this.qualityService.getSnags(projectId, {
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
      q,
      status,
    });
  }
  @Post('snags')
  @Permissions('QUALITY.SNAG.CREATE')
  @UseInterceptors(FileInterceptor('file', multerOptions))
  createSnag(@Body() data: any, @UploadedFile() file?: Express.Multer.File) {
    return this.qualityService.createSnag(data, file);
  }

  @Put('snags/:id')
  @Permissions('QUALITY.SNAG.UPDATE')
  @UseInterceptors(FileInterceptor('file', multerOptions))
  updateSnag(
    @Param('id') id: number,
    @Body() data: any,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.qualityService.updateSnag(id, data, file);
  }
  @Delete('snags/:id')
  @Permissions('QUALITY.SNAG.DELETE')
  deleteSnag(@Param('id') id: number) {
    return this.qualityService.deleteSnag(id);
  }

  // Audits
  @Get(':projectId/audits')
  @Permissions('QUALITY.AUDIT.READ')
  getAudits(@Param('projectId') projectId: number) {
    return this.qualityService.getAudits(projectId);
  }
  @Post('audits')
  @Permissions('QUALITY.AUDIT.CREATE')
  createAudit(@Body() data: any) {
    return this.qualityService.createAudit(data);
  }
  @Put('audits/:id')
  @Permissions('QUALITY.AUDIT.UPDATE')
  updateAudit(@Param('id') id: number, @Body() data: any) {
    return this.qualityService.updateAudit(id, data);
  }
  @Delete('audits/:id')
  @Permissions('QUALITY.AUDIT.DELETE')
  deleteAudit(@Param('id') id: number) {
    return this.qualityService.deleteAudit(id);
  }

  // Documents
  @Get(':projectId/documents')
  @Permissions('QUALITY.DOCUMENT.READ')
  getDocuments(@Param('projectId') projectId: number) {
    return this.qualityService.getDocuments(projectId);
  }
  @Post('documents')
  @Permissions('QUALITY.DOCUMENT.MANAGE')
  createDocument(@Body() data: any) {
    return this.qualityService.createDocument(data);
  }
  @Put('documents/:id')
  @Permissions('QUALITY.DOCUMENT.MANAGE')
  updateDocument(@Param('id') id: number, @Body() data: any) {
    return this.qualityService.updateDocument(id, data);
  }
  @Delete('documents/:id')
  @Permissions('QUALITY.DOCUMENT.MANAGE')
  deleteDocument(@Param('id') id: number) {
    return this.qualityService.deleteDocument(id);
  }

  // === STRUCTURE ENDPOINTS ===

  @Get(':projectId/structure/floor/:floorId')
  @Permissions('QUALITY.STRUCTURE.READ')
  getFloorStructure(
    @Param('projectId') projectId: number,
    @Param('floorId') floorId: number,
  ) {
    return this.structureService.getFloorStructure(projectId, floorId);
  }

  @Post(':projectId/structure/floor/:floorId/preview-build')
  @Permissions('QUALITY.STRUCTURE.MANAGE')
  previewBuild(@Param('floorId') floorId: number, @Body() data: any) {
    return this.structureService.previewBuild(floorId, data);
  }

  @Post(':projectId/structure/floor/:floorId/apply-build')
  @Permissions('QUALITY.STRUCTURE.MANAGE')
  applyBuild(@Param('floorId') floorId: number, @Body() data: any) {
    return this.structureService.applyBuild(floorId, data);
  }

  @Post('structure/copy-floor')
  @Permissions('QUALITY.STRUCTURE.MANAGE')
  copyFloorStructure(@Body() data: any) {
    return this.structureService.copyFloorStructure(data);
  }

  @Put('structure/units/:unitId')
  @Permissions('QUALITY.STRUCTURE.MANAGE')
  updateUnit(@Param('unitId') unitId: number, @Body() data: any) {
    return this.structureService.updateUnit(unitId, data);
  }

  @Delete('structure/units/:unitId')
  @Permissions('QUALITY.STRUCTURE.MANAGE')
  deleteUnit(@Param('unitId') unitId: number) {
    return this.structureService.deleteUnit(unitId);
  }

  @Post('structure/units/:unitId/rooms')
  @Permissions('QUALITY.STRUCTURE.MANAGE')
  createRoom(@Param('unitId') unitId: number, @Body() data: any) {
    return this.structureService.createRoom(unitId, data);
  }

  @Put('structure/rooms/:roomId')
  @Permissions('QUALITY.STRUCTURE.MANAGE')
  updateRoom(@Param('roomId') roomId: number, @Body() data: any) {
    return this.structureService.updateRoom(roomId, data);
  }

  @Delete('structure/rooms/:roomId')
  @Permissions('QUALITY.STRUCTURE.MANAGE')
  deleteRoom(@Param('roomId') roomId: number) {
    return this.structureService.deleteRoom(roomId);
  }
}
