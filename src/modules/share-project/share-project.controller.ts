import {
  Body,
  BadRequestException,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiTags,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { Public } from '../../common/decorators/public.decorator';
import { ShareUserRole } from '../../database/models/share-user/share-user.model';
import { ShareProjectStatus } from '../../database/models/share-project/share-project.model';
import { ShareUserAuthGuard } from '../share-user/share-user-auth.guard';
import {
  ShareUserRoleGuard,
  ShareUserRoles,
} from '../share-user/share-user-role.guard';
import {
  CreateShareProjectCategoryDto,
  CreateShareProjectDto,
  RejectShareProjectDto,
  UpdateShareProjectCategoryDto,
  UpdateShareProjectDto,
  PublicCreateShareProjectDto,
  PublicInvestmentRequestDto,
  RecordProjectViewDto,
  ToggleOwnerLeadPermitDto,
  ContactInquiryDto,
  InquiryDecisionDto,
} from './dto/share-project.dto';
import { ShareProjectService } from './share-project.service';
import { S3minioService } from '../engine/s3minio/s3minio.service';

const MAX_PROJECT_VIDEO_SIZE = 200 * 1024 * 1024;
const MAX_SITE_MEDIA_IMAGE_SIZE = 10 * 1024 * 1024;
const SITE_MEDIA_VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];
const PROJECT_MULTIPART_LIMITS = {
  limits: {
    fileSize: MAX_PROJECT_VIDEO_SIZE,
    fieldSize: 50 * 1024 * 1024,
  },
};

@ApiTags('Share Project')
@Controller('share-project')
export class ShareProjectController {
  constructor(
    private readonly service: ShareProjectService,
    private readonly fileStorage: S3minioService,
  ) {}

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('projectVideo', PROJECT_MULTIPART_LIMITS))
  @Post('owner/projects')
  create(
    @Req() req: any,
    @Body() dto: CreateShareProjectDto,
    @UploadedFile() projectVideo?: Express.Multer.File,
  ) {
    this.validateProjectVideo(projectVideo);
    return this.service.create(req.user.id, dto, projectVideo);
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Put('owner/projects/:uuid')
  update(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Body() dto: UpdateShareProjectDto,
  ) {
    return this.service.update(
      req.user.id,
      uuid,
      dto,
    );
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('owner/projects')
  mine(
    @Req() req: any,
    @Query('page') page = 1,
    @Query('limit') limit = 10,
    @Query('status') status?: ShareProjectStatus,
  ) {
    return this.service.findMine(
      req.user.id,
      Number(page),
      Number(limit),
      status,
    );
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('owner/projects/:uuid')
  mineOne(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.findMineOne(
      req.user.id,
      uuid,
    );
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Post('owner/projects/:uuid/submit')
  submit(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.submit(
      req.user.id,
      uuid,
      false,
    );
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Post('owner/projects/:uuid/resubmit')
  resubmit(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.submit(
      req.user.id,
      uuid,
      true,
    );
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('owner/projects/:uuid/status')
  status(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service
      .findMineOne(req.user.id, uuid)
      .then((project) => ({
        status: project.status,
        rejectionReason: project.rejectionReason,
      }));
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('owner/projects/:uuid/submissions')
  submissionHistory(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.submissionHistory(
      req.user.id,
      uuid,
    );
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Post('owner/projects/:uuid/publish-request')
  requestPublish(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.requestPublish(
      req.user.id,
      uuid,
    );
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Post('owner/projects/:uuid/unpublish')
  sellerUnpublish(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.sellerUnpublish(
      req.user.id,
      uuid,
    );
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Delete('owner/projects/:uuid')
  sellerDelete(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.sellerDelete(
      req.user.id,
      uuid,
    );
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('owner/projects/:uuid/investors')
  projectInvestors(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.findMineProjectInvestors(
      req.user.id,
      uuid,
    );
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('user/dashboard')
  userDashboard(@Req() req: any) {
    return this.service.userDashboard(
      req.user.id,
    );
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('user/portfolio')
  userPortfolio(@Req() req: any) {
    return this.service.userPortfolio(
      req.user.id,
    );
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('user/workspace')
  userWorkspace(@Req() req: any) {
    return this.service.userWorkspace(
      req.user.id,
    );
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('user/notifications')
  userNotifications(@Req() req: any) {
    return this.service.userNotifications(
      req.user.id,
    );
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Post('user/investments/prepare')
  prepareInvestment(
    @Req() req: any,
    @Body()
    dto: {
      projectUuid: string;
      quantity: number;
    },
  ) {
    return this.service.prepareInvestment(
      req.user.id,
      dto.projectUuid,
      Number(dto.quantity),
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/investments')
  adminInvestments(
    @Query('page') page = 1,
    @Query('limit') limit = 10,
    @Query('projectUuid') projectUuid?: string,
    @Query('trash') trash?: string,
  ) {
    return this.service.adminInvestments(
      Number(page),
      Number(limit),
      projectUuid,
      trash === 'true',
    );
  }

  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/projects')
  allProjects(
    @Query('page') page = 1,
    @Query('limit') limit = 10,
    @Query('search') search?: string,
    @Query('status') status?: ShareProjectStatus,
  ) {
    return this.service.adminList(
      status,
      Number(page),
      Number(limit),
      search,
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/projects/pending')
  pending(
    @Query('page') page = 1,
    @Query('limit') limit = 10,
  ) {
    return this.service.adminList(
      ShareProjectStatus.PENDING,
      Number(page),
      Number(limit),
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/projects/approved')
  approved(
    @Query('page') page = 1,
    @Query('limit') limit = 10,
  ) {
    return this.service.adminList(
      ShareProjectStatus.APPROVED,
      Number(page),
      Number(limit),
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/projects/rejected')
  rejected(
    @Query('page') page = 1,
    @Query('limit') limit = 10,
  ) {
    return this.service.adminList(
      ShareProjectStatus.REJECTED,
      Number(page),
      Number(limit),
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/projects/publish-requested')
  publishRequested(
    @Query('page') page = 1,
    @Query('limit') limit = 10,
  ) {
    return this.service.adminList(
      ShareProjectStatus.PUBLISH_REQUESTED,
      Number(page),
      Number(limit),
    );
  }

  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/projects/published')
  published(
    @Query('page') page = 1,
    @Query('limit') limit = 10,
  ) {
    return this.service.adminList(
      ShareProjectStatus.PUBLISHED,
      Number(page),
      Number(limit),
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/projects/unpublished')
  unpublished(
    @Query('page') page = 1,
    @Query('limit') limit = 10,
  ) {
    return this.service.adminList(
      ShareProjectStatus.UNPUBLISHED,
      Number(page),
      Number(limit),
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/projects/trash')
  trash(
    @Query('page') page = 1,
    @Query('limit') limit = 10,
  ) {
    return this.service.adminTrash(
      Number(page),
      Number(limit),
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/projects/:uuid')
  adminDetails(
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.adminDetails(uuid);
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Post('admin/projects/:uuid/approve')
  approve(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.transition(
      uuid,
      req.user.id,
      ShareProjectStatus.APPROVED,
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Post('admin/projects/:uuid/reject')
  reject(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Body() dto: RejectShareProjectDto,
  ) {
    return this.service.transition(
      uuid,
      req.user.id,
      ShareProjectStatus.REJECTED,
      dto.reason,
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Post('admin/projects/:uuid/publish')
  publish(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.transition(
      uuid,
      req.user.id,
      ShareProjectStatus.PUBLISHED,
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Post('admin/projects/:uuid/unpublish')
  unpublish(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.transition(
      uuid,
      req.user.id,
      ShareProjectStatus.UNPUBLISHED,
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Delete('admin/projects/:uuid')
  remove(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.softDelete(
      uuid,
      req.user.id,
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Patch('admin/projects/:uuid/restore')
  restore(
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.restore(uuid);
  }

  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/categories')
  allCategories() {
    return this.service.categoryList(false);
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Post('admin/categories')
  createCategory(
    @Body() dto: CreateShareProjectCategoryDto,
  ) {
    return this.service.createCategory(dto);
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Patch('admin/categories/:uuid')
  updateCategory(
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Body() dto: UpdateShareProjectCategoryDto,
  ) {
    return this.service.updateCategory(uuid, dto);
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Delete('admin/categories/:uuid')
  deleteCategory(
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.deleteCategory(uuid);
  }

  @Public()
  @Get('public/projects')
  publicProjects(
    @Query('page') page = 1,
    @Query('limit') limit = 10,
  ) {
    return this.service.publicList(
      Number(page),
      Number(limit),
    );
  }
  @Public()
  @Get('public/projects/:uuid/thumbnail')
  async publicProjectThumbnail(
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Res() res: any,
  ) {
    const { buffer, contentType } = await this.service.getProjectThumbnailBuffer(uuid);
    if (!buffer) {
      return res.status(404).send('Not found');
    }
    res.setHeader('Content-Type', contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    return res.end(buffer);
  }

  @Public()
  @Get('public/projects/:uuid')
  publicProject(
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.publicOne(uuid);
  }
  @Public()
  @Get('public/categories')
  publicCategories() {
    return this.service.categoryList(true);
  }
  @Public()
  @Get('public/stats')
  publicStats() {
    return this.service.publicStats();
  }
  @Public()
  @Get('public/locations')
  publicLocations(
    @Query('search') search?: string,
  ) {
    return this.service.publicLocations(search);
  }
  @Public()
  @Get('public/portfolio')
  publicPortfolio(
    @Query('email') email?: string,
    @Query('phone') phone?: string,
    @Query('code') code?: string,
  ) {
    return this.service.publicPortfolio({
      email,
      phone,
      code,
    });
  }
  @Public()
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('projectVideo', PROJECT_MULTIPART_LIMITS))
  @Post('public/projects')
  publicCreateProject(
    @Body() dto: PublicCreateShareProjectDto,
    @UploadedFile() projectVideo?: Express.Multer.File,
  ) {
    this.validateProjectVideo(projectVideo);
    return this.service.publicCreateProject(dto, projectVideo);
  }
  @Public()
  @Post('public/investments/request')
  publicInvestmentRequest(
    @Body() dto: PublicInvestmentRequestDto,
  ) {
    return this.service.publicInvestmentRequest(
      dto,
    );
  }
  @Public()
  @Post('public/contact')
  publicContactInquiry(@Body() dto: ContactInquiryDto) {
    return this.service.sendContactInquiry(dto);
  }
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/inquiries')
  listAdminInquiries(@Query('status') status?: string) {
    return this.service.listAdminInquiries(status);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Patch('admin/inquiries/:uuid/decision')
  decideAdminInquiry(
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Body() dto: InquiryDecisionDto,
  ) {
    return this.service.decideAdminInquiry(uuid, dto.status);
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Post('admin/investments/:uuid/approve')
  approveInvestment(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.reviewInvestment(
      uuid,
      req.user.id,
      true,
    );
  }
  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Post('admin/investments/:uuid/reject')
  rejectInvestment(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Body() dto: RejectShareProjectDto,
  ) {
    return this.service.reviewInvestment(
      uuid,
      req.user.id,
      false,
      dto.reason,
    );
  }

  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Delete('admin/investments/:uuid')
  softDeleteInvestment(
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.softDeleteInvestment(
      uuid,
    );
  }

  @ApiBearerAuth()
  @UseGuards(
    ShareUserAuthGuard,
    ShareUserRoleGuard,
  )
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Patch('admin/investments/:uuid/restore')
  restoreInvestment(
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.restoreInvestment(uuid);
  }

  // ==================== SHARE PROJECT COMPARE ====================
  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('compare')
  getCompareList(@Req() req: any) {
    return this.service.getUserCompareList(req.user.id);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Post('compare/toggle')
  toggleCompare(
    @Req() req: any,
    @Body('projectUuid') projectUuid: string,
  ) {
    return this.service.toggleProjectCompare(req.user.id, projectUuid);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Delete('compare/:uuid')
  removeCompare(
    @Req() req: any,
    @Param('uuid') uuid: string,
  ) {
    return this.service.removeProjectCompare(req.user.id, uuid);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Delete('compare')
  clearCompare(@Req() req: any) {
    return this.service.clearUserCompare(req.user.id);
  }

  // ==================== BUYER VIEW LOGS, FAVORITES & OWNER LEADS ====================
  @Public()
  @Post('public/projects/:uuid/view')
  recordProjectView(
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Body() dto: RecordProjectViewDto,
    @Req() req: any,
  ) {
    const ip =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.ip ||
      req.socket?.remoteAddress ||
      '';
    const userAgent = (req.headers['user-agent'] as string) || '';
    const authUser = req.user || (dto.viewerId ? { id: dto.viewerId } : undefined);
    return this.service.recordProjectView(uuid, dto, authUser, ip, userAgent);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('favorites')
  getFavorites(@Req() req: any) {
    return this.service.getUserFavorites(req.user.id);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('favorites/status/:uuid')
  getFavoriteStatus(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.getFavoriteStatus(req.user.id, uuid);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Post('favorites/toggle')
  toggleFavorite(
    @Req() req: any,
    @Body('projectUuid') projectUuid: string,
  ) {
    return this.service.toggleProjectFavorite(req.user.id, projectUuid);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/analytics/views')
  adminProjectViews(@Query('projectUuid') projectUuid?: string) {
    return this.service.adminProjectViews(projectUuid);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/analytics/favorites')
  adminProjectFavorites(@Query('projectUuid') projectUuid?: string) {
    return this.service.adminProjectFavorites(projectUuid);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Patch('admin/projects/:uuid/owner-lead-permit')
  setOwnerLeadPermit(
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Body() dto: ToggleOwnerLeadPermitDto,
  ) {
    return this.service.setOwnerLeadPermit(uuid, dto.allowOwnerLeadView);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Patch('admin/projects/:uuid/thumbnail')
  adminUpdateProjectThumbnail(
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Body('thumbnailUrl') thumbnailUrl: string,
  ) {
    return this.service.adminUpdateProjectThumbnail(uuid, thumbnailUrl);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Post('admin/projects/apply-default-image')
  adminApplyDefaultImage(
    @Body('defaultImageUrl') defaultImageUrl: string,
    @Body('categoryId') categoryId?: number,
  ) {
    return this.service.adminApplyDefaultImageToEmptyProjects(
      defaultImageUrl,
      categoryId ? Number(categoryId) : undefined,
    );
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('user/interested-leads')
  ownerAllInterestedLeads(@Req() req: any) {
    return this.service.ownerAllInterestedLeads(req.user.id);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('user/projects/:uuid/interested-leads')
  ownerInterestedLeads(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
  ) {
    return this.service.ownerProjectInterestedLeads(req.user.id, uuid);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Patch('user/projects/:uuid/thumbnail')
  ownerUpdateProjectThumbnail(
    @Req() req: any,
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Body('thumbnailUrl') thumbnailUrl: string,
  ) {
    return this.service.ownerUpdateProjectThumbnail(req.user.id, uuid, thumbnailUrl);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Post('user/projects/apply-default-image')
  ownerApplyDefaultImage(
    @Req() req: any,
    @Body('defaultImageUrl') defaultImageUrl: string,
  ) {
    return this.service.ownerApplyDefaultImageToEmptyProjects(req.user.id, defaultImageUrl);
  }

  @Public()
  @Get('public/projects/:uuid/documents/:docId')
  async publicProjectDocument(
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Param('docId') docId: string,
    @Res() res: any,
  ) {
    const doc = await this.service.getDocumentAsset(uuid, Number(docId));
    const url = String(doc.url || '');
    if (url.startsWith('data:')) {
      const match = url.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        const mime = match[1];
        const buffer = Buffer.from(match[2], 'base64');
        res.setHeader('Content-Type', mime);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.send(buffer);
      }
    }
    if (url.startsWith('minio://')) {
      const key = url.slice('minio://'.length);
      try {
        const { presignedUrl } = await this.fileStorage.generatePresignedDownloadUrl(key);
        return res.redirect(presignedUrl);
      } catch (error) {
        const uploadsRoot = resolve(process.cwd(), 'uploads');
        const localPath = resolve(uploadsRoot, key);
        if (!localPath.startsWith(`${uploadsRoot}${sep}`) || !existsSync(localPath)) {
          throw error;
        }
        res.setHeader('Content-Type', doc.fileType || 'application/octet-stream');
        return res.sendFile(localPath);
      }
    }
    return res.redirect(url);
  }

  private validateProjectVideo(file?: Express.Multer.File) {
    if (file && (!file.mimetype.startsWith('video/') || file.size === 0)) {
      throw new BadRequestException('Please upload a valid video file');
    }
  }

  @Public()
  @Get('public/projects/:uuid/images/:imgId')
  async publicProjectImage(
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Param('imgId') imgId: string,
    @Res() res: any,
  ) {
    const img = await this.service.getImageAsset(uuid, Number(imgId));
    const url = String(img.url || '');
    if (url.startsWith('data:')) {
      const match = url.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        const mime = match[1];
        const buffer = Buffer.from(match[2], 'base64');
        res.setHeader('Content-Type', mime);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.send(buffer);
      }
    }
    return res.redirect(url);
  }

  @Public()
  @Post('public/check-investor-account')
  checkInvestorAccount(@Body() body: { email?: string; phone?: string }) {
    return this.service.checkInvestorAccount(body?.email, body?.phone);
  }

  @Public()
  @Get('public/organizations')
  publicTopOrganizations() {
    return this.service.publicTopOrganizations();
  }

  @Public()
  @Get('public/organizations/:ownerId/logo')
  async publicOrganizationLogo(@Param('ownerId') ownerId: string, @Res() res: any) {
    const result = await this.service.getOrganizationImageBuffer(Number(ownerId), 'logo');
    if (result.redirectUrl) return res.redirect(result.redirectUrl);
    if (!result.buffer) return res.status(404).send('Not found');
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    return res.end(result.buffer);
  }

  @Public()
  @Get('public/organizations/:ownerId/cover')
  async publicOrganizationCover(@Param('ownerId') ownerId: string, @Res() res: any) {
    const result = await this.service.getOrganizationImageBuffer(Number(ownerId), 'cover');
    if (result.redirectUrl) return res.redirect(result.redirectUrl);
    if (!result.buffer) return res.status(404).send('Not found');
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    return res.end(result.buffer);
  }

  @Public()
  @Get('public/organizations/:ownerId')
  publicOrganizationChannel(
    @Param('ownerId') ownerId: string,
    @Query('viewerUserId') viewerUserId?: string,
  ) {
    return this.service.publicOrganizationChannel(
      Number(ownerId),
      viewerUserId ? Number(viewerUserId) : undefined,
    );
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('user/organizations/followers')
  getOwnerOrganizationFollowers(@Req() req: any) {
    return this.service.getOwnerOrganizationFollowers(Number(req.user.id));
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('owner/followers')
  getOwnerFollowers(@Req() req: any) {
    return this.service.getOwnerFollowers(req.user.id);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Post('user/organizations/:ownerId/follow')
  toggleOrganizationFollow(@Req() req: any, @Param('ownerId') ownerId: string) {
    return this.service.toggleOrganizationFollow(req.user.id, Number(ownerId));
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Patch('user/organizations/:ownerId/bell')
  toggleOrganizationBell(
    @Req() req: any,
    @Param('ownerId') ownerId: string,
    @Body('bellEnabled') bellEnabled: boolean,
  ) {
    return this.service.toggleOrganizationBell(req.user.id, Number(ownerId), Boolean(bellEnabled));
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('user/notifications')
  getUserNotifications(@Req() req: any) {
    return this.service.getUserNotifications(req.user.id);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Patch('user/notifications/:id/read')
  markNotificationRead(@Req() req: any, @Param('id') id: string) {
    return this.service.markNotificationRead(req.user.id, Number(id));
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Patch('user/notifications/read-all')
  markAllNotificationsRead(@Req() req: any) {
    return this.service.markAllNotificationsRead(req.user.id);
  }

  @Public()
  @Get('public/site-settings')
  publicSiteSettings() {
    return this.service.getPublicSiteSettings();
  }

  @Public()
  @Get('public/site-settings/hero-image')
  async publicHeroImage(@Res() res: any) {
    const result = await this.service.getSiteSettingImageBuffer('hero_image_url', '/image/images1.jpg');
    if (result.redirectUrl) return res.redirect(result.redirectUrl);
    if (!result.buffer) return res.status(404).send('Not found');
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    return res.end(result.buffer);
  }

  @Public()
  @Get('public/site-settings/landing-hero-slide/:index')
  async publicLandingHeroSlide(@Param('index') index: string, @Res() res: any) {
    const result = await this.service.getHeroSlideImageBuffer(Number(index) || 0, 'landing_hero_images');
    if (result.redirectUrl) return res.redirect(result.redirectUrl);
    if (!result.buffer) return res.status(404).send('Not found');
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    return res.end(result.buffer);
  }

  @Public()
  @Get('public/site-settings/hero-slide/:index')
  async publicHeroSlide(@Param('index') index: string, @Res() res: any) {
    const result = await this.service.getHeroSlideImageBuffer(Number(index) || 0);
    if (result.redirectUrl) return res.redirect(result.redirectUrl);
    if (!result.buffer) return res.status(404).send('Not found');
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    return res.end(result.buffer);
  }

  @Public()
  @Get('public/site-settings/gallery-image/:index')
  async publicGalleryImage(@Param('index') index: string, @Res() res: any) {
    const result = await this.service.getGalleryImageBuffer(Number(index) || 0);
    if (result.redirectUrl) return res.redirect(result.redirectUrl);
    if (!result.buffer) return res.status(404).send('Not found');
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    return res.end(result.buffer);
  }

  @Public()
  @Get('public/site-settings/partner-logo/:index')
  async publicPartnerLogo(@Param('index') index: string, @Res() res: any) {
    const result = await this.service.getPartnerLogoBuffer(Number(index) || 0);
    if (result.redirectUrl) return res.redirect(result.redirectUrl);
    if (!result.buffer) return res.status(404).send('Not found');
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    return res.end(result.buffer);
  }

  @Public()
  @Get('public/site-settings/logo')
  async publicSiteLogo(@Res() res: any) {
    const result = await this.service.getSiteSettingImageBuffer('site_logo_url', '/image/logo.jpeg');
    if (result.redirectUrl) return res.redirect(result.redirectUrl);
    if (!result.buffer) return res.status(404).send('Not found');
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    return res.end(result.buffer);
  }

  @Public()
  @Get('public/site-settings/projects-banner-image')
  async publicProjectsBannerImage(@Res() res: any) {
    const result = await this.service.getSiteSettingImageBuffer('projects_banner_image_url', '/image/images1.jpg');
    if (result.redirectUrl) return res.redirect(result.redirectUrl);
    if (!result.buffer) return res.status(404).send('Not found');
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    return res.end(result.buffer);
  }

  @Public()
  @Get('public/site-settings/media')
  async publicSiteSettingMedia(@Query('key') key: string, @Res() res: any) {
    const rawKey = String(key || '');
    if (!rawKey.startsWith('site-settings/') || rawKey.includes('..')) {
      return res.status(404).send('Not found');
    }
    try {
      const { presignedUrl } = await this.fileStorage.generatePresignedDownloadUrl(rawKey);
      return res.redirect(presignedUrl);
    } catch (error) {
      const uploadsRoot = resolve(process.cwd(), 'uploads');
      const localPath = resolve(uploadsRoot, rawKey);
      if (!localPath.startsWith(`${uploadsRoot}${sep}`) || !existsSync(localPath)) {
        throw error;
      }
      return res.sendFile(localPath);
    }
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', PROJECT_MULTIPART_LIMITS))
  @Post('admin/site-settings/upload')
  async uploadSiteSettingMedia(@Req() req: any, @UploadedFile() file?: Express.Multer.File) {
    if (!file || file.size === 0) {
      throw new BadRequestException('কোনো ফাইল দেওয়া হয়নি / No file was provided');
    }
    const isImage = file.mimetype.startsWith('image/');
    const isVideo = SITE_MEDIA_VIDEO_TYPES.includes(file.mimetype);
    if (isImage && file.size > MAX_SITE_MEDIA_IMAGE_SIZE) {
      throw new BadRequestException('ছবির ফাইল ১০MB-এর বেশি হতে পারবে না / Image must be 10MB or less');
    }
    if (!isImage && !isVideo) {
      throw new BadRequestException(
        'শুধু ছবি (JPG/PNG/WebP) অথবা ভিডিও (mp4/webm/mov) আপলোড করা যাবে / Only images or mp4/webm/mov videos are allowed',
      );
    }
    const storedFile = await this.fileStorage.uploadFile(
      file,
      { pathFolder: 'site-settings' },
      req.user?.id,
    );
    if (!storedFile?.filePath) {
      throw new BadRequestException('ফাইল সংরক্ষণ করা যায়নি / File storage did not return a file path');
    }
    const key = String(storedFile.filePath);
    return {
      url: `minio://${key}`,
      publicUrl: `/realbizpro/api/v1/share-project/public/site-settings/media?key=${encodeURIComponent(key)}`,
      fileName: storedFile.fileName,
      mimeType: file.mimetype,
      size: file.size,
    };
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Patch('admin/site-settings')
  updateAdminSiteSettings(
    @Body()
    body: {
      heroImageUrl?: string;
      heroSliderImages?: string[];
      landingHeroImages?: string[];
      landingHeroText?: {
        titleLine1Bn?: string;
        titleLine1En?: string;
        highlightBn?: string;
        highlightEn?: string;
        titleLine2Bn?: string;
        titleLine2En?: string;
      };
      galleryImages?: string[];
      partnerLogos?: string[];
      siteLogoUrl?: string;
      contactPhone?: string;
      contactEmail?: string;
      contactAddress?: string;
      contactAddressEn?: string;
      landingSectionColors?: Record<string, string>;
      pricingDisplayMode?: string;
      projectsBannerImageUrl?: string;
      introVideo?: string;
      trustedDeveloperImage?: string;
      investIntroImage?: string;
      inquiryImage?: string;
      experienceStats?: Array<{ valueBn?: string; valueEn?: string; labelBn?: string; labelEn?: string }>;
      testimonials?: Array<{
        nameBn?: string;
        nameEn?: string;
        roleBn?: string;
        roleEn?: string;
        quoteBn?: string;
        quoteEn?: string;
        rating?: number;
        avatarGradient?: string;
      }>;
    },
  ) {
    return this.service.updateAdminSiteSettings(body);
  }

  /* ==================== PACKAGES & SUBSCRIPTIONS ==================== */

  @Public()
  @Get('public/packages')
  getPublicPackages() {
    return this.service.getPublicPackages();
  }

  @Public()
  @Get('public/packages/:uuid/bkash-guide')
  async getPackageBkashGuide(@Param('uuid', ParseUUIDPipe) uuid: string, @Res() res: any) {
    const result = await this.service.getPackageBkashGuideBuffer(uuid);
    if (result.redirectUrl) return res.redirect(result.redirectUrl);
    if (!result.buffer) return res.status(404).send('Not found');
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    return res.end(result.buffer);
  }

  @Public()
  @Post('public/packages/:uuid/purchase')
  purchasePackage(
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @Body()
    body: {
      buyerName: string;
      buyerPhone: string;
      buyerEmail: string;
      buyerAddress?: string;
      transactionNumber?: string;
      userId?: number;
    },
  ) {
    return this.service.purchasePackage(uuid, body);
  }

  @Public()
  @Post('public/packages/gateway-success')
  async gatewayPackageSuccessPost(
    @Query('subUuid') subUuid: string,
    @Body() body: any,
    @Query() query: any,
    @Res() res: any,
  ) {
    const redirectUrl = await this.service.handleGatewayPackageSuccess(subUuid, { ...query, ...body });
    return res.redirect(redirectUrl);
  }

  @Public()
  @Get('public/packages/gateway-success')
  async gatewayPackageSuccessGet(
    @Query('subUuid') subUuid: string,
    @Query() query: any,
    @Res() res: any,
  ) {
    const redirectUrl = await this.service.handleGatewayPackageSuccess(subUuid, query);
    return res.redirect(redirectUrl);
  }

  @Public()
  @Post('public/packages/gateway-fail')
  async gatewayPackageFailPost(@Query('subUuid') subUuid: string, @Query('reason') reason: string, @Res() res: any) {
    const redirectUrl = await this.service.handleGatewayPackageAbort(subUuid, reason === 'cancelled' ? 'cancelled' : 'failed');
    return res.redirect(redirectUrl);
  }

  @Public()
  @Get('public/packages/gateway-fail')
  async gatewayPackageFailGet(@Query('subUuid') subUuid: string, @Query('reason') reason: string, @Res() res: any) {
    const redirectUrl = await this.service.handleGatewayPackageAbort(subUuid, reason === 'cancelled' ? 'cancelled' : 'failed');
    return res.redirect(redirectUrl);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard)
  @Get('user/active-package')
  getUserActivePackage(@Req() req: any) {
    return this.service.getUserActivePackage(req.user.id, req.user.email);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/packages')
  getAdminPackages() {
    return this.service.getAdminPackages();
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Post('admin/packages')
  createAdminPackage(@Body() body: any) {
    return this.service.createAdminPackage(body);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Patch('admin/packages/:uuid')
  updateAdminPackage(@Param('uuid', ParseUUIDPipe) uuid: string, @Body() body: any) {
    return this.service.updateAdminPackage(uuid, body);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Delete('admin/packages/:uuid')
  deleteAdminPackage(@Param('uuid', ParseUUIDPipe) uuid: string) {
    return this.service.deleteAdminPackage(uuid);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/package-subscriptions')
  getAdminPackageSubscriptions() {
    return this.service.getAdminPackageSubscriptions();
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Post('admin/package-subscriptions/:uuid/confirm')
  confirmAdminPackageSubscription(@Param('uuid', ParseUUIDPipe) uuid: string) {
    return this.service.confirmAdminPackageSubscription(uuid);
  }

  /* ==================== BANGLADESH MOUZA MAPS ==================== */

  @Public()
  @Get('public/mouza-maps')
  listPublicMouzaMaps(
    @Query('division') division?: string,
    @Query('district') district?: string,
    @Query('upazila') upazila?: string,
    @Query('khatianNo') khatianNo?: string,
    @Query('fileType') fileType?: string,
    @Query('q') q?: string,
  ) {
    return this.service.listMouzaMaps({ division, district, upazila, khatianNo, fileType, q });
  }

  @Public()
  @Get('public/mouza-maps/:uuid/file')
  async getPublicMouzaMapFile(@Param('uuid', ParseUUIDPipe) uuid: string, @Res() res: any) {
    const file = await this.service.getMouzaMapFileBuffer(uuid);
    if (file.buffer && file.contentType) {
      res.setHeader('Content-Type', file.contentType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.send(file.buffer);
    }
    return res.redirect(file.redirectUrl);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Get('admin/mouza-maps')
  listAdminMouzaMaps(@Query('q') q?: string) {
    return this.service.listMouzaMaps({ q });
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Post('admin/mouza-maps')
  createAdminMouzaMap(@Body() body: any) {
    return this.service.createAdminMouzaMap(body);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Patch('admin/mouza-maps/:uuid')
  updateAdminMouzaMap(@Param('uuid', ParseUUIDPipe) uuid: string, @Body() body: any) {
    return this.service.updateAdminMouzaMap(uuid, body);
  }

  @ApiBearerAuth()
  @UseGuards(ShareUserAuthGuard, ShareUserRoleGuard)
  @ShareUserRoles(ShareUserRole.SUPER_ADMIN)
  @Delete('admin/mouza-maps/:uuid')
  deleteAdminMouzaMap(@Param('uuid', ParseUUIDPipe) uuid: string) {
    return this.service.deleteAdminMouzaMap(uuid);
  }
}
