import { BadRequestException, Controller, Get, Header, Param, ParseIntPipe, Query, Request, StreamableFile, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ProjectRegisterReportsService, registerExcel, registerPdf } from './project-register-reports.service';

@Controller('project-register-reports')
@UseGuards(JwtAuthGuard)
export class ProjectRegisterReportsController {
  constructor(private readonly reports: ProjectRegisterReportsService) {}

  @Get(':projectId/:reportId')
  @Header('Cache-Control', 'private, no-store')
  @Header('Access-Control-Expose-Headers', 'Content-Disposition')
  async report(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('reportId') reportId: string,
    @Query('format') format: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('q') q: string | undefined,
    @Query('page') page: string | undefined,
    @Request() req,
  ) {
    if (format !== undefined && format !== 'pdf' && format !== 'xlsx') throw new BadRequestException('Unsupported report format');
    if ([from, to, q, page].some((value) => value !== undefined && typeof value !== 'string')) throw new BadRequestException('Invalid report filters');
    const report = await this.reports.snapshot(projectId, reportId, req.user, { from, to, q, page }, Boolean(format));
    if (!format) return report;
    const [day, time] = new Date(Date.parse(report.generatedAt) + 330 * 60_000).toISOString().slice(0, 19).split('T');
    const stamp = `${day.split('-').reverse().join('-')}_${time.replace(/:/g, '')}`;
    const file = format === 'pdf' ? await registerPdf(report) : registerExcel(report);
    return new StreamableFile(file, {
      type: format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: `attachment; filename="${reportId}_project-${projectId}_${stamp}-IST.${format}"`,
    });
  }
}
