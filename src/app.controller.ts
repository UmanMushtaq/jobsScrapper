import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { AppService } from './app.service';
import { RevertDestination } from './job-search/run';
import { renderCompanyJobsPage } from './job-search/company-scan/page';
import { readProgress } from './job-search/company-scan/progress';
import { startCompanyScanProcess } from './job-search/company-scan/in-app-timer';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  @Header('content-type', 'text/html; charset=utf-8')
  async home(): Promise<string> {
    return this.appService.renderDashboard();
  }

  @Get('history')
  @Header('content-type', 'text/html; charset=utf-8')
  async history(): Promise<string> {
    return this.appService.getHistoryPage();
  }

  @Get('platform-status')
  @Header('content-type', 'text/html; charset=utf-8')
  async platformStatus(): Promise<string> {
    return this.appService.getPlatformStatusPage();
  }

  // Ops/diagnostics page — Sources/Schedulers/System status/Gemini panels, moved off
  // the home dashboard (July 15 2026) so the homepage is just job listings.
  @Get('system')
  @Header('content-type', 'text/html; charset=utf-8')
  async systemPage(): Promise<string> {
    return this.appService.getSystemPage();
  }

  // Read-only Sources & Applications analytics page — separate route, separate data
  // fetch from the home dashboard (see AppService.getAnalyticsPage).
  @Get('analytics')
  @Header('content-type', 'text/html; charset=utf-8')
  async analyticsPage(@Query('days') days?: string): Promise<string> {
    return this.appService.getAnalyticsPage(days);
  }

  @Get('logs')
  @Header('content-type', 'text/html; charset=utf-8')
  async logsPage(): Promise<string> {
    return this.appService.getLogsPage();
  }

  @Get('api/platform-status')
  async platformStatusApi() {
    return this.appService.getPlatformStatusJson();
  }

  @Get('api/applied')
  async appliedJobsApi() {
    return this.appService.getAppliedJobs();
  }

  @Get('jobs/tailored-cv')
  @Header('content-type', 'text/html; charset=utf-8')
  async tailoredCv(@Query('hash') hash: string): Promise<string> {
    return this.appService.getTailoredCvPage(hash ?? '');
  }

  @Get('health')
  async health() {
    return this.appService.getHealth();
  }

  @Get('test-gemini')
  async testGemini() {
    return this.appService.testGemini();
  }

  @Get('api/gemini-status')
  async geminiStatus() {
    return this.appService.getGeminiStatusLite();
  }

  @Get('api/schedulers')
  async schedulersStatus() {
    return this.appService.getSchedulersStatus();
  }

  @Get('debug/keys')
  async validateKeys(@Query('force') force?: string) {
    return this.appService.validateGeminiKeys(force === 'true');
  }

  @Post('run-now')
  async runNow(@Res() response: Response): Promise<void> {
    await this.appService.runNow();
    response.redirect('/');
  }

  // Results of the company scan (Node.js / NestJS / full-stack roles at the companies in the sheet).
  @Get('company-jobs')
  @Header('content-type', 'text/html; charset=utf-8')
  async companyJobs(): Promise<string> {
    return renderCompanyJobsPage();
  }

  // Live progress of a running scan. The page above asks for this every two seconds.
  @Get('company-jobs/progress')
  companyJobsProgress(): unknown {
    return readProgress();
  }

  // The "Run scan now" button on that page. The scan runs in its own process, so this returns at once.
  @Post('run/companies')
  runCompanies(@Res() response: Response): void {
    startCompanyScanProcess([], (m) => console.log(m));
    response.redirect('/company-jobs');
  }

  @Post('run/apec')
  async runApec(@Res() response: Response): Promise<void> {
    void this.appService.runApecFull();
    response.redirect('/');
  }

  @Post('run/indeed')
  async runIndeed(@Res() response: Response): Promise<void> {
    void this.appService.runSource('indeed');
    response.redirect('/');
  }

  @Post('run/talentio')
  async runTalentio(@Res() response: Response): Promise<void> {
    void this.appService.runSource('talentio');
    response.redirect('/');
  }

  @Post('run/eures')
  async runEures(@Res() response: Response): Promise<void> {
    void this.appService.runSource('eures');
    response.redirect('/');
  }

  @Post('run/stepstone-de')
  async runStepstoneDe(@Res() response: Response): Promise<void> {
    void this.appService.runSource('stepstone-de');
    response.redirect('/');
  }

  // Main dashboard actions — no gate of any kind, fire immediately on click, exactly as
  // before the password-gate experiment (which was reverted after Uman clarified the
  // actual requirement was a destination picker on the History page's Revert only).
  @Post('jobs/:jobId/applied')
  async dashboardJobApplied(
    @Param('jobId') jobId: string,
    @Body('title') title: string,
    @Body('company') company: string,
    @Body('score') score: string,
    @Body('source') source: string,
    @Res() response: Response,
  ): Promise<void> {
    await this.appService.dashboardJobApplied(jobId, { title, company, score: Number(score) || 0, source });
    response.redirect('/history?tab=applied');
  }

  @Post('jobs/:jobId/dismiss')
  async dashboardJobDismiss(
    @Param('jobId') jobId: string,
    @Res() response: Response,
  ): Promise<void> {
    await this.appService.dashboardJobDismiss(jobId);
    response.redirect('/');
  }

  // History page's Revert — the only gated-by-choice (not password) action: Uman picks
  // where the job should go (listing / dismissed / applied) before anything is written.
  @Post('jobs/revert')
  async revertJobStatus(
    @Body('url') url: string,
    @Body('destination') destination: string,
    @Res() response: Response,
  ): Promise<void> {
    if (destination !== 'listing' && destination !== 'dismissed' && destination !== 'applied') {
      response.status(400).json({ ok: false, error: 'destination must be "listing", "dismissed", or "applied".' });
      return;
    }
    const result = await this.appService.revertJobStatus(url, destination as RevertDestination);
    response.status(200).json({ ok: true, previousStatus: result.previousStatus, newStatus: result.newStatus });
  }

  @Post('jobs/applied')
  async markApplied(
    @Body('url') url: string,
    @Body('title') title: string,
    @Body('company') company: string,
    @Body('score') score: string,
    @Body('source') source: string,
    @Res() response: Response,
  ): Promise<void> {
    await this.appService.markApplied(url, { title, company, score: Number(score) || 0, source });
    response.redirect('/history?tab=applied');
  }

  @Post('jobs/dismissed')
  async markDismissed(
    @Body('url') url: string,
    @Body('title') title: string,
    @Body('company') company: string,
    @Body('score') score: string,
    @Body('source') source: string,
    @Res() response: Response,
  ): Promise<void> {
    await this.appService.markDismissed(url, { title, company, score: Number(score) || 0, source });
    response.redirect('/history?tab=dismissed');
  }

  @Post('telegram/webhook')
  async telegramWebhook(
    @Body() update: Record<string, unknown>,
    @Headers('x-telegram-bot-api-secret-token') secret: string,
  ): Promise<{ ok: boolean }> {
    await this.appService.handleTelegramWebhook(update, secret);
    return { ok: true };
  }

  @Get('admin')
  @Header('content-type', 'text/html; charset=utf-8')
  async adminPage(
    @Headers('cookie') cookie: string,
    @Query('updated') updated?: string,
  ): Promise<string> {
    const flash = updated === '1' ? 'updated' : undefined;
    return this.appService.getAdminPage(cookie, flash);
  }

  @Post('admin/login')
  async adminLogin(
    @Body('password') password: string,
    @Res() res: Response,
  ): Promise<void> {
    this.appService.adminLogin(password, res);
  }

  @Post('admin/logout')
  async adminLogout(@Res() res: Response): Promise<void> {
    this.appService.adminLogout(res);
  }

  @Post('admin/recover')
  async adminRecover(@Res() res: Response): Promise<void> {
    await this.appService.adminRecover(res);
  }

  @Post('admin/update-permit')
  async adminUpdatePermit(
    @Body('permitName') permitName: string,
    @Body('expiry') expiry: string,
    @Headers('cookie') cookie: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.appService.adminUpdatePermit(permitName, expiry, cookie, res);
  }

  @Get('jobs/answer-questions')
  @Header('content-type', 'text/html; charset=utf-8')
  async answerQuestionsForm(@Query('hash') hash?: string): Promise<string> {
    return this.appService.getAnswerQuestionsPage(hash);
  }

  @Post('jobs/answer-questions')
  @Header('content-type', 'text/html; charset=utf-8')
  async answerQuestionsSubmit(
    @Body('company') company: string,
    @Body('title') title: string,
    @Body('description') description: string,
    @Body('questions') questions: string,
    @Body('hash') hash: string,
  ): Promise<string> {
    return this.appService.submitAnswerQuestions(company ?? '', title ?? '', description ?? '', questions ?? '', hash ?? '');
  }

}

