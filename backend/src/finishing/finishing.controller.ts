import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Request, Res, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { SaveFinishingActivityDto, SaveFinishingProgressDto, SaveFinishingScheduleDto, ReorderFinishingDto, FinishingPlanningLinksDto } from './finishing.dto';
import { FinishingService } from './finishing.service';
import { Auditable } from '../audit/auditable.decorator';
import { ProgressBatch, ScheduleBatch } from './finishing.dto';

@Controller('finishing/:projectId')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform:true }))
export class FinishingController {
  constructor(private service: FinishingService) {}
  @Get()
  @Permissions('EXECUTION.FINISHING.READ')
  board(@Param('projectId', ParseIntPipe) project: number, @Request() req: any, @Query('compact') compact?:string) {
    return this.service.board(project, req.user, true, compact==='1');
  }
  @Get('options')
  @Permissions('EXECUTION.FINISHING.READ')
  options(@Param('projectId', ParseIntPipe) project:number,@Request() req:any){
    return this.service.boardOptions(project,req.user);
  }
  @Put('progress/batch')
  @Permissions('EXECUTION.FINISHING.UPDATE')
  progressBatch(@Param('projectId', ParseIntPipe) project:number,@Request() req:any,@Body() dto:ProgressBatch){
    return this.service.saveBatch(project,req.user,'progress',dto.entries);
  }
  @Put('schedule/batch')
  @Permissions('EXECUTION.FINISHING.SCHEDULE')
  @Auditable('EXECUTION','UPDATE_FINISHING_SCHEDULE','projectId')
  scheduleBatch(@Param('projectId', ParseIntPipe) project:number,@Request() req:any,@Body() dto:ScheduleBatch){
    return this.service.saveBatch(project,req.user,'schedule',dto.entries);
  }
  @Get('reports/:format')
  @Permissions('EXECUTION.FINISHING.READ')
  async report(@Param('projectId', ParseIntPipe) project: number, @Param('format') format: string, @Request() req: any, @Query('tower') tower: string, @Query('floor') floor: string, @Query('vendor') vendor: string, @Query('category') category: string, @Query('scope') scope: string, @Query('activity') activity:string, @Res() res: Response) {
    const data = await this.service.report(project, req.user, {tower,floor,vendor,category,scope,activity}, format, req.query.mode);
    const stamp = new Date(Date.now()+330*60000).toISOString().slice(0,19).replace(/[:T]/g,'-');
    res.type(format==='pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.attachment(`finishing-${project}-${stamp}-IST.${format}`).send(data);
  }
  @Post('activities')
  @Permissions('EXECUTION.FINISHING.MANAGE')
  create(@Param('projectId', ParseIntPipe) project: number, @Request() req: any, @Body() dto: SaveFinishingActivityDto) {
    return this.service.saveActivity(project, req.user, dto);
  }
  @Post('activities/reorder')
  @Permissions('EXECUTION.FINISHING.MANAGE')
  reorder(@Param('projectId', ParseIntPipe) project:number,@Request() req:any,@Body() dto:ReorderFinishingDto){return this.service.reorder(project,req.user,dto.ids);}
  @Put('activities/:activityId/planning-links')
  @Permissions('EXECUTION.FINISHING.LINK')
  @Auditable('EXECUTION','LINK_FINISHING_PLANNING','activityId')
  link(@Param('projectId', ParseIntPipe) project:number,@Param('activityId', ParseIntPipe) id:number,@Request() req:any,@Body() dto:FinishingPlanningLinksDto){return this.service.savePlanningLinks(project,id,req.user,dto.links);}
  @Post('push-planning')
  @Permissions('EXECUTION.FINISHING.PUSH')
  @Auditable('EXECUTION','PUSH_FINISHING_PLANNING','projectId')
  push(@Param('projectId', ParseIntPipe) project:number,@Request() req:any){return this.service.pushPlanning(project,req.user);}
  @Put('activities/:activityId')
  @Permissions('EXECUTION.FINISHING.MANAGE')
  edit(@Param('projectId', ParseIntPipe) project: number, @Param('activityId', ParseIntPipe) id: number, @Request() req: any, @Body() dto: SaveFinishingActivityDto) {
    return this.service.saveActivity(project, req.user, dto, id);
  }
  @Delete('activities/:activityId')
  @Permissions('EXECUTION.FINISHING.MANAGE')
  @Auditable('EXECUTION', 'DELETE_FINISHING_ACTIVITY', 'activityId')
  remove(@Param('projectId', ParseIntPipe) project: number, @Param('activityId', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.deleteActivity(project, id, req.user);
  }
  @Get('activities/:activityId/targets/:targetId/history')
  @Permissions('EXECUTION.FINISHING.READ')
  history(@Param('projectId', ParseIntPipe) project: number, @Param('activityId', ParseIntPipe) id: number, @Param('targetId', ParseIntPipe) target: number, @Request() req: any) {
    return this.service.history(project, id, target, req.user);
  }
  @Put('activities/:activityId/targets/:targetId')
  @Permissions('EXECUTION.FINISHING.UPDATE', 'EXECUTION.FINISHING.VERIFY')
  update(@Param('projectId', ParseIntPipe) project: number, @Param('activityId', ParseIntPipe) id: number, @Param('targetId', ParseIntPipe) target: number, @Request() req: any, @Body() dto: SaveFinishingProgressDto) {
    return this.service.update(project, id, target, req.user, dto);
  }
  @Put('activities/:activityId/targets/:targetId/schedule')
  @Permissions('EXECUTION.FINISHING.SCHEDULE')
  @Auditable('EXECUTION', 'UPDATE_FINISHING_SCHEDULE', 'activityId')
  schedule(@Param('projectId', ParseIntPipe) project: number, @Param('activityId', ParseIntPipe) id: number, @Param('targetId', ParseIntPipe) target: number, @Request() req: any, @Body() dto: SaveFinishingScheduleDto) {
    return this.service.saveSchedule(project, id, target, req.user, dto);
  }
  @Get('activities/:activityId/targets/:targetId/schedule/history')
  @Permissions('EXECUTION.FINISHING.READ')
  scheduleHistory(@Param('projectId', ParseIntPipe) project: number, @Param('activityId', ParseIntPipe) id: number, @Param('targetId', ParseIntPipe) target: number, @Request() req: any) {
    return this.service.scheduleHistory(project, id, target, req.user);
  }
}
