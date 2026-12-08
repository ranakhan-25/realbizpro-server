import { BadRequestException, ForbiddenException, Injectable, InternalServerErrorException, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { MailerService } from '@nestjs-modules/mailer';
import { ConfigService } from '@nestjs/config';
import { SslcommerzService } from '../system/subscription-payments/sslcommerz.service';
import { Op, QueryTypes, Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { ShareUser, ShareUserRole, ShareUserStatus } from '../../database/models/share-user/share-user.model';
import { ShareProject, ShareProjectStatus } from '../../database/models/share-project/share-project.model';
import { ShareProjectCategory } from '../../database/models/share-project/share-project-category.model';
import { ShareProjectImage } from '../../database/models/share-project/share-project-image.model';
import { ShareProjectDocument } from '../../database/models/share-project/share-project-document.model';
import { ShareProjectSubmission } from '../../database/models/share-project/share-project-submission.model';
import { ShareProjectReview, ShareProjectReviewDecision } from '../../database/models/share-project/share-project-review.model';
import { ShareProjectStatusHistory } from '../../database/models/share-project/share-project-status-history.model';
import { ShareProjectInvestment, ShareProjectInvestmentStatus } from '../../database/models/share-project/share-project-investment.model';
import { ShareProjectCompare } from '../../database/models/share-project/share-project-compare.model';
import { ShareProjectView } from '../../database/models/share-project/share-project-view.model';
import { ShareProjectFavorite } from '../../database/models/share-project/share-project-favorite.model';
import {
  CreateShareProjectCategoryDto,
  CreateShareProjectDto,
  RejectShareProjectDto,
  UpdateShareProjectCategoryDto,
  UpdateShareProjectDto,
  PublicCreateShareProjectDto,
  PublicInvestmentRequestDto,
  RecordProjectViewDto,
  ContactInquiryDto,
} from './dto/share-project.dto';
import { BANGLADESH_DIVISIONS, ALL_BANGLADESH_DISTRICTS } from '../locations/locations.data';
import { EmailService } from '../email/email.service';
import { S3minioService } from '../engine/s3minio/s3minio.service';
import * as argon2 from 'argon2';
import * as nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';

@Injectable()
export class ShareProjectService implements OnModuleInit {
  constructor(
    @InjectModel(ShareProject) private readonly projectModel: typeof ShareProject,
    @InjectModel(ShareUser) private readonly shareUserModel: typeof ShareUser,
    @InjectModel(ShareProjectCategory) private readonly categoryModel: typeof ShareProjectCategory,
    @InjectModel(ShareProjectImage) private readonly imageModel: typeof ShareProjectImage,
    @InjectModel(ShareProjectDocument) private readonly documentModel: typeof ShareProjectDocument,
    @InjectModel(ShareProjectSubmission) private readonly submissionModel: typeof ShareProjectSubmission,
    @InjectModel(ShareProjectReview) private readonly reviewModel: typeof ShareProjectReview,
    @InjectModel(ShareProjectStatusHistory) private readonly historyModel: typeof ShareProjectStatusHistory,
    @InjectModel(ShareProjectInvestment) private readonly investmentModel: typeof ShareProjectInvestment,
    @InjectModel(ShareProjectCompare) private readonly compareModel: typeof ShareProjectCompare,
    @InjectModel(ShareProjectView) private readonly viewModel: typeof ShareProjectView,
    @InjectModel(ShareProjectFavorite) private readonly favoriteModel: typeof ShareProjectFavorite,
    private readonly sequelize: Sequelize,
    private readonly emailService: EmailService,
    private readonly fileStorage: S3minioService,
    @Optional() private readonly mailerService?: MailerService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly sslcommerzService?: SslcommerzService,
  ) {}

  async onModuleInit() {
    try {
      await this.sequelize.query(`
        ALTER TABLE share_projects
        ADD COLUMN IF NOT EXISTS allow_owner_lead_view BOOLEAN NOT NULL DEFAULT false;
        ALTER TABLE share_projects
        ADD COLUMN IF NOT EXISTS booked_shares INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE share_projects
        ADD COLUMN IF NOT EXISTS land_size VARCHAR(120) NULL;
        ALTER TABLE share_projects
        ADD COLUMN IF NOT EXISTS proposed_flats INTEGER NULL;
        ALTER TABLE share_projects
        ADD COLUMN IF NOT EXISTS apartments_per_floor INTEGER NULL;
        ALTER TABLE share_projects
        ADD COLUMN IF NOT EXISTS land_facing VARCHAR(40) NULL;
        ALTER TABLE share_projects
        ADD COLUMN IF NOT EXISTS corner_plot VARCHAR(10) NULL;
        ALTER TABLE share_projects
        ADD COLUMN IF NOT EXISTS nearby_facilities TEXT NULL;
        ALTER TABLE share_projects
        ADD COLUMN IF NOT EXISTS handover_date DATE NULL;
      `);
      await this.sequelize.query(`
        CREATE TABLE IF NOT EXISTS share_project_views (
          id BIGSERIAL PRIMARY KEY,
          uuid UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
          project_uuid UUID NOT NULL,
          viewer_id BIGINT NULL,
          viewer_name VARCHAR(200) NULL,
          viewer_email VARCHAR(200) NULL,
          viewer_phone VARCHAR(60) NULL,
          visitor_key VARCHAR(160) NULL,
          ip_address VARCHAR(80) NULL,
          user_agent VARCHAR(500) NULL,
          viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          deleted_at TIMESTAMPTZ NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sp_views_project ON share_project_views(project_uuid);
        CREATE INDEX IF NOT EXISTS idx_sp_views_viewer ON share_project_views(viewer_id);
      `);
      await this.sequelize.query(`
        CREATE TABLE IF NOT EXISTS share_project_favorites (
          id BIGSERIAL PRIMARY KEY,
          uuid UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
          project_uuid UUID NOT NULL,
          user_id BIGINT NOT NULL,
          user_name VARCHAR(200) NULL,
          user_email VARCHAR(200) NULL,
          user_phone VARCHAR(60) NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          deleted_at TIMESTAMPTZ NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sp_fav_project ON share_project_favorites(project_uuid);
        CREATE INDEX IF NOT EXISTS idx_sp_fav_user ON share_project_favorites(user_id);
      `);
      await this.sequelize.query(`
        CREATE TABLE IF NOT EXISTS share_project_inquiries (
          id BIGSERIAL PRIMARY KEY,
          uuid UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
          name VARCHAR(200) NOT NULL,
          phone VARCHAR(60) NOT NULL,
          email VARCHAR(200) NOT NULL,
          address TEXT NULL,
          message TEXT NULL,
          status VARCHAR(20) NOT NULL DEFAULT 'pending',
          submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          decided_at TIMESTAMPTZ NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          deleted_at TIMESTAMPTZ NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sp_inquiries_status ON share_project_inquiries(status);
        CREATE INDEX IF NOT EXISTS idx_sp_inquiries_submitted ON share_project_inquiries(submitted_at DESC);
      `);
    } catch (err) {
      console.error('Failed to ensure share-project analytics tables:', err);
    }

  }

  private thumbnailProjectionLiteral() {
    return this.sequelize.literal(`CASE
      WHEN thumbnail_url IS NULL THEN ''
      WHEN thumbnail_url LIKE 'data:image%' THEN CONCAT('/realbizpro/api/v1/share-project/public/projects/', uuid, '/thumbnail')
      ELSE thumbnail_url
    END`);
  }

  private lightweightProjectAttributes(): any[] {
    return [
      'id',
      'uuid',
      'code',
      'ownerId',
      'categoryId',
      'name',
      'description',
      'location',
      'totalInvestmentAmount',
      'totalShares',
      'bookedShares',
      'pricePerShare',
      'minimumInvestment',
      'expectedAnnualReturn',
      'startDate',
      'endDate',
      'status',
      'rejectionReason',
      'submittedAt',
      'publishedAt',
      'allowOwnerLeadView',
      'creatorName',
      'creatorEmail',
      'creatorPhone',
      'companyName',
      'userType',
      'businessType',
      'tradeLicenseNo',
      'tinBinNo',
      'websiteUrl',
      'socialLink',
      'officeAddress',
      'nidNumber',
      'profession',
      'designation',
      'memberCount',
      'communityRegNo',
      'communityPurpose',
      'approxSizeSqFt',
      'perSqFtRate',
      'totalApproxCost',
      'landSize',
      'proposedFlats',
      'apartmentsPerFloor',
      'landFacing',
      'cornerPlot',
      'nearbyFacilities',
      'handoverDate',
      'createdAt',
      'updatedAt',
      'deletedAt',
      [this.thumbnailProjectionLiteral(), 'thumbnailUrl'],
    ];
  }

  private publicProjectCache = new Map<string, { data: any; expiry: number }>();
  private publicListCache = new Map<string, { data: any; expiry: number }>();
  private categoryListCache = new Map<string, { data: any; expiry: number }>();
  private topOrgsCache: { data: any[]; expiry: number } | null = null;
  private orgChannelCache = new Map<number, { data: any; expiry: number }>();
  private siteSettingsCache: {
    data: {
      heroImageUrl: string;
      heroSliderImages: string[];
      galleryImages: string[];
      siteLogoUrl: string;
      contactPhone: string;
      contactEmail: string;
      contactAddress: string;
      contactAddressEn: string;
      landingSectionColors: Record<string, string>;
      pricingDisplayMode: string;
      projectsBannerImageUrl: string;
      introVideo?: string;
      trustedDeveloperImage?: string;
      experienceStats?: Array<{ valueBn: string; valueEn: string; labelBn: string; labelEn: string }>;
      updatedAt?: string;
    };
    expiry: number;
  } | null = null;
  private validCategoryCache = new Map<number, number>();

  public clearPublicCache() {
    this.publicProjectCache.clear();
    this.publicListCache.clear();
    this.categoryListCache.clear();
    this.topOrgsCache = null;
    this.orgChannelCache.clear();
    this.siteSettingsCache = null;
  }

  private generateCode(prefix: string, name: string) {
    const letters = name.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 2).padEnd(2, 'X');
    const now = new Date();
    const date = `${String(now.getDate()).padStart(2, '0')}${String(now.getMonth() + 1).padStart(2, '0')}${now.getFullYear()}`;
    const random = Math.random().toString(36).slice(2, 6).toUpperCase();
    return `${prefix}-${letters}-${date}-${random}`;
  }

  private generateInvestmentCode(investorName: string, investorPhone: string) {
    const cleanName = (investorName || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const namePrefix = (cleanName.slice(0, 2) || 'IN').padEnd(2, 'X');
    const cleanPhone = (investorPhone || '').replace(/[^0-9]/g, '');
    const phoneSuffix = cleanPhone.length >= 2 ? cleanPhone.slice(-2) : (cleanPhone || '00').padStart(2, '0');
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const hours = String(now.getHours()).padStart(2, '0');
    const mins = String(now.getMinutes()).padStart(2, '0');
    const secs = String(now.getSeconds()).padStart(2, '0');
    return `${namePrefix}@${phoneSuffix}-${year}${month}${day}${hours}${mins}${secs}`;
  }

  private async getShareUserIdentity(userId: number) {
    const user = await this.shareUserModel.findByPk(userId, {
      attributes: ['id', 'uuid', 'name', 'email', 'phone', 'allowLeadView'],
    });
    const email = user?.email?.trim().toLowerCase() || null;
    return { user, email };
  }

  private ownerProjectWhere(ownerId: number, email?: string | null) {
    if (!email) return { ownerId };
    return {
      [Op.or]: [
        { ownerId },
        Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('creator_email')), email),
      ],
    };
  }

  private async ensureCategory(categoryId: number) {
    const now = Date.now();
    const cachedExpiry = this.validCategoryCache.get(categoryId);
    if (cachedExpiry && cachedExpiry > now) return;
    const category = await this.categoryModel.findByPk(categoryId, { attributes: ['id'], raw: true });
    if (!category) throw new BadRequestException('Project category does not exist');
    this.validCategoryCache.set(categoryId, now + 60_000);
  }

  private async ownProject(uuid: string, ownerId: number) {
    const project = await this.projectModel.findOne({ where: { uuid } });
    if (!project) throw new NotFoundException('Share Project not found');
    const { email } = await this.getShareUserIdentity(ownerId);
    const matchesEmail = Boolean(email && project.creatorEmail?.trim().toLowerCase() === email);
    if (project.ownerId !== ownerId && !matchesEmail) throw new ForbiddenException('You can only manage your own projects');
    return project;
  }

  private async syncAssets(
    projectUuid: string,
    dto: CreateShareProjectDto | UpdateShareProjectDto,
    transaction: Transaction,
    skipDestroy = false,
  ) {
    if (!skipDestroy) {
      await Promise.all([
        this.imageModel.destroy({ where: { projectId: projectUuid }, transaction }),
        this.documentModel.destroy({ where: { projectId: projectUuid }, transaction }),
      ]);
    }
    const writes: Promise<any>[] = [];
    if (dto.images?.length) {
      writes.push(
        this.imageModel.bulkCreate(
          dto.images.map((image, index) => ({
            projectId: projectUuid,
            url: image.url,
            altText: image.altText || image.title,
            sortOrder: image.sortOrder ?? index,
          })) as any,
          { transaction },
        ),
      );
    }
    if (dto.documents?.length) {
      writes.push(
        this.documentModel.bulkCreate(
          dto.documents.map((document) => ({
            projectId: projectUuid,
            title: document.title || 'Project Document',
            url: document.url,
            fileType: document.fileType,
          })) as any,
          { transaction },
        ),
      );
    }
    if (writes.length) await Promise.all(writes);
  }

  private async storeProjectVideo(file: Express.Multer.File, ownerId: number) {
    const storedFile = await this.fileStorage.uploadFile(
      file,
      { pathFolder: 'share-project/videos' },
      ownerId,
    );
    if (!storedFile.filePath) {
      throw new BadRequestException('Project video storage did not return a file path');
    }
    return {
      title: 'Project Video',
      url: `minio://${storedFile.filePath}`,
      fileType: file.mimetype,
    };
  }

  private projectIncludes() {
    return [] as any;
  }

  private normalizeBookedShares(totalShares: number, rawBooked?: number): number {
    const total = Math.max(0, Math.floor(Number(totalShares || 0)));
    const booked = Math.max(0, Math.floor(Number(rawBooked ?? 0)));
    if (booked > total) {
      throw new BadRequestException('Booked shares cannot exceed total shares');
    }
    return booked;
  }

  private async getConfirmedInvestmentSums(projectUuids: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    const unique = [...new Set(projectUuids.filter(Boolean))];
    if (!unique.length) return map;
    const rows = (await this.sequelize.query(
      `SELECT project_uuid, COALESCE(SUM(quantity), 0)::int AS qty
       FROM share_project_investments
       WHERE project_uuid IN (:uuids) AND status = :status AND deleted_at IS NULL
       GROUP BY project_uuid`,
      {
        replacements: { uuids: unique, status: ShareProjectInvestmentStatus.CONFIRMED },
        type: 'SELECT' as any,
      },
    )) as unknown as Array<{ project_uuid: string; qty: number }>;
    for (const r of rows || []) {
      map.set(r.project_uuid, Number(r.qty || 0));
    }
    return map;
  }

  private attachShareAvailability(item: any, confirmedQty = 0) {
    const total = Math.max(0, Number(item.totalShares || 0));
    const booked = Math.max(0, Number(item.bookedShares || 0));
    const sold = Math.min(total, booked + Math.max(0, Number(confirmedQty || 0)));
    item.bookedShares = booked;
    item.soldShares = sold;
    item.availableShares = Math.max(0, total - sold);
    return item;
  }

  async create(ownerId: number, dto: CreateShareProjectDto, projectVideo?: Express.Multer.File) {
    const [, { user, email }] = await Promise.all([
      this.ensureCategory(dto.categoryId),
      this.getShareUserIdentity(ownerId),
    ]);
    const videoDocument = projectVideo
      ? await this.storeProjectVideo(projectVideo, ownerId)
      : undefined;
    const assetsDto = videoDocument
      ? { ...dto, documents: [...(dto.documents || []), videoDocument] }
      : dto;
    const transaction = await this.sequelize.transaction();
    let project: ShareProject;
    try {
      const approxSize = dto.approxSizeSqFt !== undefined ? Number(dto.approxSizeSqFt) : null;
      const perSqFt = dto.perSqFtRate !== undefined ? Number(dto.perSqFtRate) : null;
      const approxCost =
        dto.totalApproxCost !== undefined
          ? Number(dto.totalApproxCost)
          : approxSize && perSqFt
            ? Math.round(approxSize * perSqFt * 100) / 100
            : null;

      project = await this.projectModel.create({
        code: (dto as any).code || this.generateCode('SP', dto.name),
        creatorName: (dto as any).creatorName || user?.name || null,
        creatorEmail: ((dto as any).creatorEmail || email || '').trim().toLowerCase() || null,
        creatorPhone: (dto as any).creatorPhone || user?.phone || null,
        companyName: dto.companyName || (dto.userType === 'community' ? 'Community Cooperative' : null),
        userType: dto.userType || null,
        nidNumber: dto.nidNumber || null,
        profession: dto.profession || null,
        designation: dto.designation || null,
        memberCount: dto.memberCount || null,
        communityRegNo: dto.communityRegNo || null,
        communityPurpose: dto.communityPurpose || null,
        businessType: dto.businessType || null,
        tradeLicenseNo: dto.tradeLicenseNo || null,
        tinBinNo: dto.tinBinNo || null,
        websiteUrl: dto.websiteUrl || null,
        socialLink: dto.socialLink || null,
        officeAddress: dto.officeAddress || null,
        approxSizeSqFt: approxSize !== null ? approxSize.toString() : null,
        perSqFtRate: perSqFt !== null ? perSqFt.toString() : null,
        totalApproxCost: approxCost !== null ? approxCost.toString() : null,
        landSize: dto.landSize?.trim() || null,
        proposedFlats: dto.proposedFlats !== undefined ? Number(dto.proposedFlats) : null,
        apartmentsPerFloor: dto.apartmentsPerFloor !== undefined ? Number(dto.apartmentsPerFloor) : null,
        landFacing: dto.landFacing?.trim() || null,
        cornerPlot: dto.cornerPlot?.trim() || null,
        nearbyFacilities: dto.nearbyFacilities?.trim() || null,
        handoverDate: dto.handoverDate?.trim() || null,
        ownerId,
        categoryId: dto.categoryId,
        name: dto.name,
        description: dto.description,
        location: dto.location,
        thumbnailUrl: dto.thumbnailUrl || dto.images?.[0]?.url || null,
        totalInvestmentAmount: dto.totalInvestmentAmount,
        totalShares: dto.totalShares,
        bookedShares: this.normalizeBookedShares(
          dto.totalShares,
          dto.bookedShares !== undefined ? dto.bookedShares : project.bookedShares,
        ),
        pricePerShare: dto.pricePerShare,
        minimumInvestment: dto.minimumInvestment,
        expectedAnnualReturn: dto.expectedAnnualReturn,
        startDate: dto.startDate,
        endDate: dto.endDate,
        status: ShareProjectStatus.DRAFT,
      } as any, { transaction });
      await Promise.all([
        this.syncAssets(project.uuid, assetsDto, transaction, true),
        this.historyModel.create(
          { projectId: project.uuid, fromStatus: ShareProjectStatus.DRAFT, toStatus: ShareProjectStatus.DRAFT, changedBy: ownerId, note: 'Draft created' },
          { transaction },
        ),
      ]);
      await transaction.commit();
      this.clearPublicCache();
      const json = project.toJSON() as any;
      if (typeof json.thumbnailUrl === 'string' && json.thumbnailUrl.startsWith('data:image')) {
        json.thumbnailUrl = `/realbizpro/api/v1/share-project/public/projects/${json.uuid}/thumbnail`;
      }
      return json;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  async update(ownerId: number, uuid: string, dto: UpdateShareProjectDto) {
    await this.ensureCategory(dto.categoryId);
    const project = await this.ownProject(uuid, ownerId);
    if (
      ![
        ShareProjectStatus.DRAFT,
        ShareProjectStatus.PENDING,
        ShareProjectStatus.REJECTED,
        ShareProjectStatus.UNPUBLISHED,
      ].includes(project.status)
    ) {
      throw new BadRequestException(
        'Request For Publish বা Published অবস্থায় প্রজেক্ট আপডেট করা যাবে না। শুধুমাত্র Pending, Unpublished, Draft বা Rejected অবস্থায় এডিট করা যাবে।',
      );
    }
    return this.sequelize.transaction(async (transaction) => {
      const fromStatus = project.status;
      const savedVideo = await this.documentModel.findOne({
        where: { projectId: uuid, title: 'Project Video' },
        transaction,
      });
      const includesSavedVideo = dto.documents?.some((document) => document.title === 'Project Video');
      const assetsDto = savedVideo && !includesSavedVideo
        ? { ...dto, documents: [...(dto.documents || []), savedVideo.toJSON()] }
        : dto;
      const approxSize = dto.approxSizeSqFt !== undefined ? Number(dto.approxSizeSqFt) : null;
      const perSqFt = dto.perSqFtRate !== undefined ? Number(dto.perSqFtRate) : null;
      const approxCost =
        dto.totalApproxCost !== undefined
          ? Number(dto.totalApproxCost)
          : approxSize && perSqFt
            ? Math.round(approxSize * perSqFt * 100) / 100
            : null;

      await project.update({
        categoryId: dto.categoryId,
        name: dto.name,
        description: dto.description,
        location: dto.location,
        thumbnailUrl: dto.thumbnailUrl || dto.images?.[0]?.url || project.thumbnailUrl || null,
        totalInvestmentAmount: dto.totalInvestmentAmount,
        totalShares: dto.totalShares,
        bookedShares: this.normalizeBookedShares(
          dto.totalShares,
          dto.bookedShares !== undefined ? dto.bookedShares : project.bookedShares,
        ),
        pricePerShare: dto.pricePerShare,
        minimumInvestment: dto.minimumInvestment,
        expectedAnnualReturn: dto.expectedAnnualReturn,
        startDate: dto.startDate,
        endDate: dto.endDate,
        ...(dto.creatorName !== undefined ? { creatorName: dto.creatorName } : {}),
        ...(dto.creatorEmail !== undefined ? { creatorEmail: dto.creatorEmail } : {}),
        ...(dto.creatorPhone !== undefined ? { creatorPhone: dto.creatorPhone } : {}),
        ...(dto.companyName !== undefined ? { companyName: dto.companyName } : {}),
        ...(dto.userType !== undefined ? { userType: dto.userType } : {}),
        ...(dto.nidNumber !== undefined ? { nidNumber: dto.nidNumber } : {}),
        ...(dto.profession !== undefined ? { profession: dto.profession } : {}),
        ...(dto.designation !== undefined ? { designation: dto.designation } : {}),
        ...(dto.memberCount !== undefined ? { memberCount: dto.memberCount } : {}),
        ...(dto.communityRegNo !== undefined ? { communityRegNo: dto.communityRegNo } : {}),
        ...(dto.communityPurpose !== undefined ? { communityPurpose: dto.communityPurpose } : {}),
        ...(dto.businessType !== undefined ? { businessType: dto.businessType } : {}),
        ...(dto.tradeLicenseNo !== undefined ? { tradeLicenseNo: dto.tradeLicenseNo } : {}),
        ...(dto.tinBinNo !== undefined ? { tinBinNo: dto.tinBinNo } : {}),
        ...(dto.websiteUrl !== undefined ? { websiteUrl: dto.websiteUrl } : {}),
        ...(dto.socialLink !== undefined ? { socialLink: dto.socialLink } : {}),
        ...(dto.officeAddress !== undefined ? { officeAddress: dto.officeAddress } : {}),
        ...(approxSize !== null ? { approxSizeSqFt: approxSize.toString() } : {}),
        ...(perSqFt !== null ? { perSqFtRate: perSqFt.toString() } : {}),
        ...(approxCost !== null ? { totalApproxCost: approxCost.toString() } : {}),
        ...(dto.landSize !== undefined ? { landSize: dto.landSize.trim() || null } : {}),
        ...(dto.proposedFlats !== undefined ? { proposedFlats: Number(dto.proposedFlats) } : {}),
        ...(dto.apartmentsPerFloor !== undefined ? { apartmentsPerFloor: Number(dto.apartmentsPerFloor) } : {}),
        ...(dto.landFacing !== undefined ? { landFacing: dto.landFacing.trim() || null } : {}),
        ...(dto.cornerPlot !== undefined ? { cornerPlot: dto.cornerPlot.trim() || null } : {}),
        ...(dto.nearbyFacilities !== undefined ? { nearbyFacilities: dto.nearbyFacilities.trim() || null } : {}),
        ...(dto.handoverDate !== undefined ? { handoverDate: dto.handoverDate.trim() || null } : {}),
        status: project.status === ShareProjectStatus.REJECTED ? ShareProjectStatus.DRAFT : project.status,
      } as any, { transaction });
      await this.syncAssets(uuid, assetsDto, transaction);
      await this.historyModel.create({ projectId: uuid, fromStatus, toStatus: project.status, changedBy: ownerId, note: 'Project details updated' }, { transaction });
      this.clearPublicCache();
      return project.toJSON();
    });
  }

  async findMine(ownerId: number, page = 1, limit = 10, status?: ShareProjectStatus) {
    const { email } = await this.getShareUserIdentity(ownerId);
    const ownerWhere = this.ownerProjectWhere(ownerId, email);
    const where: any = status ? { [Op.and]: [ownerWhere, { status }] } : ownerWhere;
    const { rows, count } = await this.projectModel.findAndCountAll({
      where,
      attributes: this.lightweightProjectAttributes(),
      limit,
      offset: (page - 1) * limit,
      order: [['createdAt', 'DESC']],
    });
    const confirmedMap = await this.getConfirmedInvestmentSums(rows.map((r) => r.uuid));
    const data = rows.map((r) => this.attachShareAvailability(r.toJSON(), confirmedMap.get(r.uuid) || 0));
    return { data, meta: { total: count, page, limit, totalPages: Math.ceil(count / limit) } };
  }

  async userDashboard(ownerId: number) {
    const { email } = await this.getShareUserIdentity(ownerId);
    const personalWhere: any = email
      ? {
          [Op.or]: [
            { investorId: ownerId },
            Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('investor_email')), email),
          ],
        }
      : { investorId: ownerId };

    const [projects, personalInvestments] = await Promise.all([
      this.projectModel.findAll({
        where: this.ownerProjectWhere(ownerId, email),
        attributes: [
          'uuid',
          'name',
          'status',
          'totalInvestmentAmount',
          'totalShares',
          'bookedShares',
          'pricePerShare',
          'startDate',
          'endDate',
          'createdAt',
          'updatedAt',
        ],
        order: [['updatedAt', 'DESC']],
      }),
      this.investmentModel.findAll({
        where: personalWhere,
        order: [['createdAt', 'DESC']],
      }),
    ]);

    const counts: Record<string, number> = {
      draft: 0,
      pending: 0,
      approved: 0,
      rejected: 0,
      published: 0,
      unpublished: 0,
    };

    const projectValueOf = (p: { totalShares?: number; pricePerShare?: string | number; totalInvestmentAmount?: string | number }) => {
      const shareCalc = Number(p.totalShares || 0) * Number(p.pricePerShare || 0);
      return shareCalc > 0 ? shareCalc : Number(p.totalInvestmentAmount || 0);
    };

    let totalShareValue = 0;
    let totalShares = 0;
    for (const project of projects) {
      counts[project.status] = (counts[project.status] || 0) + 1;
      totalShareValue += projectValueOf(project);
      totalShares += Number(project.totalShares || 0);
    }

    const ownerProjectUuids = projects.map((p) => p.uuid);
    const ownerProjectInvestments = ownerProjectUuids.length
      ? await this.investmentModel.findAll({
          where: { projectId: { [Op.in]: ownerProjectUuids } },
          order: [['createdAt', 'DESC']],
        })
      : [];

    // Lookup names for all referenced projects & investors cleanly without fragile includes
    const allInvestmentsMap = new Map<string, ShareProjectInvestment>();
    for (const inv of ownerProjectInvestments) allInvestmentsMap.set(inv.uuid, inv);
    for (const inv of personalInvestments) {
      if (!allInvestmentsMap.has(inv.uuid)) allInvestmentsMap.set(inv.uuid, inv);
    }
    const allInvestments = Array.from(allInvestmentsMap.values()).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );

    const projectByUuid = new Map<string, any>(projects.map((p) => [p.uuid, p]));
    const extraProjectUuids = [
      ...new Set(allInvestments.map((i) => i.projectId).filter((id) => id && !projectByUuid.has(id))),
    ];
    const investorIds = [...new Set(allInvestments.map((i) => Number(i.investorId)).filter(Boolean))];
    const [extraProjects, investors] = await Promise.all([
      extraProjectUuids.length
        ? this.projectModel.findAll({
            where: { uuid: { [Op.in]: extraProjectUuids } },
            attributes: ['uuid', 'name', 'status', 'totalInvestmentAmount', 'totalShares', 'bookedShares', 'pricePerShare', 'startDate', 'endDate', 'createdAt'],
          })
        : Promise.resolve([]),
      investorIds.length
        ? this.shareUserModel.findAll({
            where: { id: { [Op.in]: investorIds } },
            attributes: ['id', 'name', 'email'],
          })
        : Promise.resolve([]),
    ]);
    for (const ep of extraProjects) projectByUuid.set(ep.uuid, ep);
    const investorById = new Map<number, ShareUser>(investors.map((u) => [Number(u.id), u]));

    const hasOwnedProjects = projects.length > 0;
    const primaryInvestments = hasOwnedProjects ? ownerProjectInvestments : personalInvestments;
    const confirmedPrimary = primaryInvestments.filter((i) => i.status === ShareProjectInvestmentStatus.CONFIRMED);

    // Sold shares & collection metrics
    const soldSharesByProject = new Map<string, number>();
    let bookedSharesTotal = 0;
    for (const proj of projects) {
      const b = Math.max(0, Number((proj as any).bookedShares || 0));
      bookedSharesTotal += b;
      soldSharesByProject.set(proj.uuid, (soldSharesByProject.get(proj.uuid) || 0) + b);
    }
    let soldShares = bookedSharesTotal;
    let totalCollected = 0;
    for (const inv of confirmedPrimary) {
      const qty = Number(inv.quantity || 0);
      soldShares += qty;
      totalCollected += Number(inv.totalAmount || inv.shareValue || 0);
      soldSharesByProject.set(inv.projectId, (soldSharesByProject.get(inv.projectId) || 0) + qty);
    }

    let effectiveShareValue = totalShareValue;
    let effectiveTotalProjects = projects.length;
    if (!hasOwnedProjects && confirmedPrimary.length > 0) {
      effectiveShareValue = confirmedPrimary.reduce((s, i) => s + Number(i.totalAmount || i.shareValue || 0), 0);
      effectiveTotalProjects = new Set(confirmedPrimary.map((i) => i.projectId)).size;
      const investedProjectIds = [...new Set(confirmedPrimary.map((i) => i.projectId))];
      totalShares = investedProjectIds.reduce(
        (s, pid) => s + Number(projectByUuid.get(pid)?.totalShares || 0),
        0,
      );
    }
    const remainingShares = Math.max(0, totalShares - soldShares);

    // Trailing 12 months timeline ending in current month
    const now = new Date();
    const months: Array<{
      year: number;
      monthIndex: number;
      endOfMonth: Date;
      startOfMonth: Date;
      shareValue: number;
      collected: number;
      monthlyCollected: number;
      monthlyTarget: number;
      projectCount: number;
      pendingCount: number;
      rejectedCount: number;
    }> = [];

    for (let offset = 11; offset >= 0; offset -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      const startOfMonth = new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0);
      const endOfMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
      months.push({
        year: d.getFullYear(),
        monthIndex: d.getMonth(),
        startOfMonth,
        endOfMonth,
        shareValue: 0,
        collected: 0,
        monthlyCollected: 0,
        monthlyTarget: 0,
        projectCount: 0,
        pendingCount: 0,
        rejectedCount: 0,
      });
    }

    const durationMonthsForProject = (p: any) => {
      if (p.startDate && p.endDate) {
        const s = new Date(p.startDate);
        const e = new Date(p.endDate);
        const diff = (e.getFullYear() - s.getFullYear()) * 12 + (e.getMonth() - s.getMonth()) + 1;
        if (Number.isFinite(diff) && diff >= 1) return Math.min(diff, 60);
      }
      return 12;
    };

    for (const m of months) {
      let cumShareVal = 0;
      let cumProjCount = 0;
      let cumPending = 0;
      let cumRejected = 0;
      let monthTarget = 0;

      if (hasOwnedProjects) {
        for (const p of projects) {
          const created = new Date(p.createdAt);
          if (created <= m.endOfMonth) {
            const pVal = projectValueOf(p);
            cumShareVal += pVal;
            cumProjCount += 1;
            if (p.status === ShareProjectStatus.PENDING) cumPending += 1;
            if (p.status === ShareProjectStatus.REJECTED) cumRejected += 1;
            monthTarget += pVal / durationMonthsForProject(p);
          }
        }
      } else {
        const seenProj = new Set<string>();
        for (const inv of confirmedPrimary) {
          const created = new Date(inv.createdAt);
          if (created <= m.endOfMonth) {
            cumShareVal += Number(inv.totalAmount || inv.shareValue || 0);
            seenProj.add(inv.projectId);
          }
        }
        cumProjCount = seenProj.size;
      }

      let cumCollected = 0;
      let mCollected = 0;
      for (const inv of confirmedPrimary) {
        const created = new Date(inv.createdAt);
        const amt = Number(inv.totalAmount || inv.shareValue || 0);
        if (created <= m.endOfMonth) cumCollected += amt;
        if (created >= m.startOfMonth && created <= m.endOfMonth) mCollected += amt;
      }

      m.shareValue = Math.round(cumShareVal);
      m.collected = Math.round(cumCollected);
      m.monthlyCollected = Math.round(mCollected);
      m.monthlyTarget = Math.round(monthTarget);
      m.projectCount = cumProjCount;
      m.pendingCount = cumPending;
      m.rejectedCount = cumRejected;
    }

    const currMonth = months[months.length - 1];
    const prevMonth = months[months.length - 2];
    const pctDelta = (curr: number, prev: number) => {
      if (prev > 0) return Number((((curr - prev) / prev) * 100).toFixed(1));
      return curr > 0 ? 100 : 0;
    };

    // Allocation by project (top 4 + Others)
    const allocMap = new Map<string, number>();
    if (hasOwnedProjects) {
      for (const p of projects) {
        const v = projectValueOf(p);
        if (v > 0) allocMap.set(p.name, (allocMap.get(p.name) || 0) + v);
      }
    } else {
      for (const inv of confirmedPrimary) {
        const pname = projectByUuid.get(inv.projectId)?.name || 'Project';
        const v = Number(inv.totalAmount || inv.shareValue || 0);
        if (v > 0) allocMap.set(pname, (allocMap.get(pname) || 0) + v);
      }
    }
    const sortedAlloc = Array.from(allocMap.entries())
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value);
    const allocation = sortedAlloc.slice(0, 4);
    if (sortedAlloc.length > 4) {
      const othersValue = sortedAlloc.slice(4).reduce((s, x) => s + x.value, 0);
      if (othersValue > 0) allocation.push({ name: 'Others', value: othersValue });
    }

    // Top projects by sell-through %
    const topProjectPool = hasOwnedProjects
      ? projects
      : [...new Set(confirmedPrimary.map((i) => i.projectId))]
          .map((pid) => projectByUuid.get(pid))
          .filter(Boolean);
    const topProjects = topProjectPool
      .map((p: any) => {
        const tot = Number(p.totalShares || 0);
        const sold = soldSharesByProject.get(p.uuid) || 0;
        const soldPercent = tot > 0 ? Math.min(100, Math.round((sold / tot) * 100)) : 0;
        return {
          uuid: p.uuid,
          name: p.name,
          soldShares: sold,
          totalShares: tot,
          soldPercent,
          value: projectValueOf(p),
        };
      })
      .sort((a, b) => b.soldPercent - a.soldPercent || b.value - a.value)
      .slice(0, 4);

    // Recent transactions
    const recentTransactions = allInvestments.slice(0, 8).map((inv) => {
      const investorUser = investorById.get(Number(inv.investorId));
      const shareholderName =
        inv.investorName?.trim() ||
        investorUser?.name ||
        inv.investorEmail ||
        investorUser?.email ||
        `Investor #${inv.investorId}`;
      const projectName = projectByUuid.get(inv.projectId)?.name || 'Share Project';
      const status =
        inv.status === ShareProjectInvestmentStatus.CONFIRMED
          ? 'paid'
          : inv.status === ShareProjectInvestmentStatus.PREPARED
            ? 'pending'
            : 'overdue';
      return {
        uuid: inv.uuid,
        code: inv.code || null,
        shareholderName,
        projectUuid: inv.projectId,
        projectName,
        quantity: Number(inv.quantity || 0),
        amount: Number(inv.totalAmount || inv.shareValue || 0),
        status,
        rawStatus: inv.status,
        createdAt: inv.createdAt,
      };
    });

    // Leaderboard based on confirmed investment activity across user's projects / investments
    const leaderMap = new Map<string, { name: string; pts: number; totalAmount: number; shares: number; count: number }>();
    for (const inv of confirmedPrimary) {
      const investorUser = investorById.get(Number(inv.investorId));
      const key =
        (inv.investorEmail || investorUser?.email || '').trim().toLowerCase() ||
        `user:${inv.investorId}`;
      const name =
        inv.investorName?.trim() ||
        investorUser?.name ||
        inv.investorEmail ||
        investorUser?.email ||
        `Investor #${inv.investorId}`;
      const amt = Number(inv.totalAmount || inv.shareValue || 0);
      const qty = Number(inv.quantity || 0);
      const pts = 100 + qty * 25 + Math.round(amt / 1000);
      const prev = leaderMap.get(key) || { name, pts: 0, totalAmount: 0, shares: 0, count: 0 };
      prev.pts += pts;
      prev.totalAmount += amt;
      prev.shares += qty;
      prev.count += 1;
      leaderMap.set(key, prev);
    }
    const leaderboard = Array.from(leaderMap.values())
      .sort((a, b) => b.pts - a.pts || b.totalAmount - a.totalAmount)
      .slice(0, 5);

    return {
      counts,
      totalProjects: effectiveTotalProjects,
      totalShareValue: effectiveShareValue,
      totalCollected,
      totalShares,
      soldShares,
      remainingShares,
      growth: {
        shareValueDeltaPct: pctDelta(currMonth.shareValue, prevMonth.shareValue),
        projectDeltaPct: pctDelta(currMonth.projectCount, prevMonth.projectCount),
        pendingDeltaPct: pctDelta(currMonth.pendingCount, prevMonth.pendingCount),
        rejectedDeltaPct: pctDelta(currMonth.rejectedCount, prevMonth.rejectedCount),
      },
      monthlySeries: months.map((m) => ({
        year: m.year,
        monthIndex: m.monthIndex,
        shareValue: m.shareValue,
        collected: m.collected,
        monthlyCollected: m.monthlyCollected,
        monthlyTarget: m.monthlyTarget,
        projectCount: m.projectCount,
        pendingCount: m.pendingCount,
        rejectedCount: m.rejectedCount,
      })),
      allocation,
      topProjects,
      recentTransactions,
      leaderboard,
      recentProjects: projects.slice(0, 5),
    };
  }

  async userNotifications(ownerId: number) {
    const { email } = await this.getShareUserIdentity(ownerId);
    const projects = await this.projectModel.findAll({
      where: this.ownerProjectWhere(ownerId, email),
      attributes: ['uuid', 'name', 'status', 'rejectionReason', 'updatedAt'],
      order: [['updatedAt', 'DESC']],
    });
    return projects.map((project) => ({
      uuid: project.uuid,
      projectName: project.name,
      type: project.status === ShareProjectStatus.REJECTED ? 'project_rejected' : 'project_update',
      title: project.status === ShareProjectStatus.REJECTED ? 'Project rejected' : `Project ${project.status}`,
      message: project.rejectionReason || `Your project is currently ${project.status}.`,
      read: false,
      createdAt: project.updatedAt,
    }));
  }

  async prepareInvestment(investorId: number, projectUuid: string, quantity: number) {
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new BadRequestException('Share quantity must be a positive integer');
    }
    const project = await this.projectModel.findOne({
      where: { uuid: projectUuid, status: ShareProjectStatus.PUBLISHED },
    });
    if (!project) throw new NotFoundException('Published Share Project not found');
    const confirmedMap = await this.getConfirmedInvestmentSums([project.uuid]);
    const availableShares = Math.max(
      0,
      Number(project.totalShares || 0) - Number(project.bookedShares || 0) - (confirmedMap.get(project.uuid) || 0),
    );
    if (quantity > availableShares) {
      throw new BadRequestException('Requested quantity exceeds available project shares');
    }

    const { user, email } = await this.getShareUserIdentity(investorId);
    const sharePrice = Number(project.pricePerShare);
    const shareValue = sharePrice * quantity;
    const serviceFee = Math.round(shareValue * 0.01 * 100) / 100;
    const investment = await this.investmentModel.create({
      code: this.generateInvestmentCode(user?.name || 'INV', user?.phone || ''),
      investorName: user?.name || null,
      investorEmail: email || null,
      investorPhone: user?.phone || null,
      projectId: project.uuid,
      investorId,
      quantity,
      sharePrice: sharePrice.toFixed(2),
      shareValue: shareValue.toFixed(2),
      serviceFee: serviceFee.toFixed(2),
      totalAmount: (shareValue + serviceFee).toFixed(2),
      status: ShareProjectInvestmentStatus.CONFIRMED,
    } as any);
    return { data: investment, message: 'Investment confirmed successfully' };
  }

  async userPortfolio(investorId: number) {
    const { email } = await this.getShareUserIdentity(investorId);
    const where: any = email
      ? {
          [Op.or]: [
            { investorId },
            Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('investor_email')), email),
          ],
        }
      : { investorId };
    const investments = await this.investmentModel.findAll({
      where,
      order: [['createdAt', 'DESC']],
    });
    const projectUuids = [...new Set(investments.map((row) => row.projectId))];
    const projects = projectUuids.length ? await this.projectModel.findAll({
      where: { uuid: { [Op.in]: projectUuids } },
      attributes: ['uuid', 'name', 'location', 'status', 'thumbnailUrl'],
    }) : [];
    const projectByUuid = new Map(projects.map((project) => [project.uuid, project]));
    const rows = investments.map((row) => {
      const project = projectByUuid.get(row.projectId);
      return {
        uuid: row.uuid,
        code: row.code,
        projectUuid: row.projectId,
        projectName: project?.name || '',
        location: project?.location || '',
        thumbnailUrl: project?.thumbnailUrl || '',
        quantity: row.quantity,
        sharePrice: row.sharePrice,
        shareValue: row.shareValue,
        serviceFee: row.serviceFee,
        totalAmount: row.totalAmount,
        status: row.status,
        createdAt: row.createdAt,
      };
    });
    return { investments: rows, shares: rows, payments: [], profits: [], reports: [] };
  }

  /**
   * Returns only the signed-in Share User's own project-owner and investor data.
   * This deliberately does not read from RealBiz organization, Accounts or CRM tables.
   */
  async userWorkspace(userId: number) {
    const [dashboard, ownerProjectResult, portfolio] = await Promise.all([
      this.userDashboard(userId),
      this.findMine(userId, 1, 100),
      this.userPortfolio(userId),
    ]);

    const investments = portfolio.investments || [];
    const totalInvestment = investments.reduce(
      (total, investment: any) => total + Number(investment.totalAmount || 0),
      0,
    );
    const totalShares = investments.reduce(
      (total, investment: any) => total + Number(investment.quantity || 0),
      0,
    );

    return {
      dashboard,
      ownerProjects: ownerProjectResult.data,
      investments,
      summary: {
        ownerProjectCount: ownerProjectResult.meta.total,
        investmentCount: investments.length,
        totalInvestment,
        totalShares,
      },
    };
  }

  async adminInvestments(page = 1, limit = 10, projectUuid?: string, trash = false) {
    const where: any = {};
    if (projectUuid) {
      where.projectId = projectUuid;
    }
    if (trash) {
      where.deletedAt = { [Op.ne]: null };
    }
    const { rows, count } = await this.investmentModel.findAndCountAll({
      where,
      paranoid: !trash,
      limit,
      offset: (page - 1) * limit,
      order: [['createdAt', 'DESC']],
    });
    const projectUuids = [...new Set(rows.map((row) => row.projectId))];
    const investorIds = [...new Set(rows.map((row) => row.investorId))];
    const [projects, investors] = await Promise.all([
      projectUuids.length
        ? this.projectModel.findAll({
            where: { uuid: { [Op.in]: projectUuids } },
            attributes: ['uuid', 'name', 'location', 'status', [this.thumbnailProjectionLiteral(), 'thumbnailUrl']],
            paranoid: false,
          })
        : Promise.resolve([]),
      investorIds.length
        ? this.shareUserModel.findAll({
            where: { id: { [Op.in]: investorIds } },
            attributes: ['id', 'uuid', 'name', 'email', 'phone'],
            paranoid: false,
          })
        : Promise.resolve([]),
    ]);
    const projectByUuid = new Map(projects.map((project) => [project.uuid, project]));
    const investorById = new Map(investors.map((investor) => [investor.id, investor]));
    const data = rows.map((row) => {
      const user = investorById.get(row.investorId);
      const displayName = row.investorName || user?.name || null;
      const displayEmail = row.investorEmail || user?.email || null;
      const displayPhone = row.investorPhone || user?.phone || null;
      return {
        id: row.id,
        uuid: row.uuid,
        code: row.code,
        projectUuid: row.projectId,
        project: projectByUuid.get(row.projectId) || null,
        investor: user
          ? {
              id: user.id,
              uuid: user.uuid,
              name: displayName,
              email: displayEmail,
              phone: displayPhone,
            }
          : null,
        investorName: displayName,
        investorEmail: displayEmail,
        investorPhone: displayPhone,
        quantity: row.quantity,
        sharePrice: row.sharePrice,
        shareValue: row.shareValue,
        serviceFee: row.serviceFee,
        totalAmount: row.totalAmount,
        status: row.status,
        createdAt: row.createdAt,
        deletedAt: row.deletedAt,
      };
    });
    return { data, meta: { total: count, page, limit, totalPages: Math.ceil(count / limit) } };
  }

  async findMineOne(ownerId: number, uuid: string) {
    const project = await this.ownProject(uuid, ownerId);
    const reloaded = await project.reload({ include: this.projectIncludes() });
    const confirmedMap = await this.getConfirmedInvestmentSums([reloaded.uuid]);
    return this.attachShareAvailability(reloaded.toJSON(), confirmedMap.get(reloaded.uuid) || 0);
  }

  async submit(ownerId: number, uuid: string, resubmit = false) {
    const project = await this.ownProject(uuid, ownerId);
    const allowed = resubmit ? project.status === ShareProjectStatus.REJECTED : [ShareProjectStatus.DRAFT, ShareProjectStatus.REJECTED].includes(project.status);
    if (!allowed) throw new BadRequestException(resubmit ? 'Only rejected projects can be resubmitted' : 'Project cannot be submitted in its current status');
    return this.sequelize.transaction(async (transaction) => {
      const fromStatus = project.status;
      await project.update({ status: ShareProjectStatus.PENDING, rejectionReason: null, submittedAt: new Date() }, { transaction });
      await this.submissionModel.create({ projectId: uuid, type: resubmit ? 'resubmission' : 'submission', submittedBy: ownerId }, { transaction });
      await this.historyModel.create({ projectId: uuid, fromStatus, toStatus: ShareProjectStatus.PENDING, changedBy: ownerId, note: resubmit ? 'Rejected project resubmitted' : 'Project submitted for approval' }, { transaction });
      return project.reload({ transaction });
    });
  }

  async submissionHistory(ownerId: number, uuid: string) {
    await this.ownProject(uuid, ownerId);
    const submissions = await this.submissionModel.findAll({ where: { projectId: uuid }, order: [['createdAt', 'DESC']] });
    const history = await this.historyModel.findAll({ where: { projectId: uuid }, order: [['createdAt', 'DESC']] });
    return { submissions, history };
  }

  async requestPublish(ownerId: number, uuid: string) {
    const project = await this.ownProject(uuid, ownerId);
    const allowed = [ShareProjectStatus.APPROVED, ShareProjectStatus.UNPUBLISHED].includes(project.status);
    if (!allowed) {
      throw new BadRequestException('শুধুমাত্র অনুমোদিত (Approved) বা আনপাবলিশড (Unpublished) প্রজেক্ট পাবলিশের অনুরোধ করা যাবে।');
    }
    return this.sequelize.transaction(async (transaction) => {
      const fromStatus = project.status;
      await project.update({ status: ShareProjectStatus.PUBLISH_REQUESTED }, { transaction });
      await this.submissionModel.create({ projectId: uuid, type: 'publish_request', submittedBy: ownerId }, { transaction });
      await this.historyModel.create({
        projectId: uuid,
        fromStatus,
        toStatus: ShareProjectStatus.PUBLISH_REQUESTED,
        changedBy: ownerId,
        note: 'Seller submitted publish request',
      }, { transaction });
      this.clearPublicCache();
      return project.reload({ transaction });
    });
  }

  async sellerUnpublish(ownerId: number, uuid: string) {
    const project = await this.ownProject(uuid, ownerId);
    if (project.status !== ShareProjectStatus.PUBLISHED) {
      throw new BadRequestException('শুধুমাত্র পাবলিশড প্রজেক্ট আনপাবলিশ করা যাবে।');
    }
    return this.sequelize.transaction(async (transaction) => {
      const fromStatus = project.status;
      await project.update({ status: ShareProjectStatus.UNPUBLISHED }, { transaction });
      await this.historyModel.create({
        projectId: uuid,
        fromStatus,
        toStatus: ShareProjectStatus.UNPUBLISHED,
        changedBy: ownerId,
        note: 'Seller unpublished the project for editing',
      }, { transaction });
      this.clearPublicCache();
      return project.reload({ transaction });
    });
  }

  async sellerDelete(ownerId: number, uuid: string) {
    const project = await this.ownProject(uuid, ownerId);
    // Rule: "তবে কোন প্রজেক্ট এ কোন Buyer এর ডাটা থাকলে ঔই প্রজেক্ট ডিলেট করা যাবে না।"
    const buyerInvestmentCount = await this.investmentModel.count({
      where: { projectId: project.uuid },
      paranoid: false,
    });
    if (buyerInvestmentCount > 0) {
      throw new BadRequestException('এই প্রজেক্টে বায়ারের ইনভেস্টমেন্ট তথ্য রয়েছে, তাই এটি ডিলেট করা যাবে না।');
    }
    if (project.status === ShareProjectStatus.PUBLISHED) {
      throw new BadRequestException('পাবলিশড প্রজেক্ট সরাসরি ডিলেট করা যাবে না। অনুগ্রহ করে প্রথমে আনপাবলিশ করুন।');
    }
    await project.destroy();
    await this.historyModel.create({
      projectId: uuid,
      fromStatus: project.status,
      toStatus: project.status,
      changedBy: ownerId,
      note: 'Project deleted by seller',
    });
    this.clearPublicCache();
    return { success: true, message: 'প্রজেক্টটি সফলভাবে মুছে ফেলা হয়েছে।' };
  }

  async findMineProjectInvestors(ownerId: number, uuid: string) {
    const project = await this.ownProject(uuid, ownerId);
    // Only approved/confirmed investments are visible to the seller
    const investments = await this.investmentModel.findAll({
      where: {
        projectId: project.uuid,
        status: ShareProjectInvestmentStatus.CONFIRMED,
      },
      order: [['updatedAt', 'DESC']],
    });
    return investments;
  }

  async adminList(status?: ShareProjectStatus, page = 1, limit = 10, search?: string) {
    const where: any = {};
    if (status) where.status = status;
    if (search) where[Op.or] = [{ name: { [Op.like]: `%${search}%` } }, { location: { [Op.like]: `%${search}%` } }];
    const { rows, count } = await this.projectModel.findAndCountAll({
      where,
      attributes: this.lightweightProjectAttributes(),
      limit,
      offset: (page - 1) * limit,
      order: [['createdAt', 'DESC']],
    });
    const confirmedMap = await this.getConfirmedInvestmentSums(rows.map((r) => r.uuid));
    const data = rows.map((r) => this.attachShareAvailability(r.toJSON(), confirmedMap.get(r.uuid) || 0));
    return { data, meta: { total: count, page, limit, totalPages: Math.ceil(count / limit) } };
  }

  async adminDetails(uuid: string) {
    const project = await this.projectModel.findOne({ where: { uuid }, paranoid: false });
    if (!project) throw new NotFoundException('Share Project not found');
    const [owner, category, documents, images, confirmedMap] = await Promise.all([
      project.ownerId ? this.shareUserModel.findByPk(project.ownerId) : Promise.resolve(null),
      project.categoryId ? this.categoryModel.findByPk(project.categoryId) : Promise.resolve(null),
      this.documentModel.findAll({ where: { projectId: project.uuid }, order: [['createdAt', 'ASC']] }),
      this.imageModel.findAll({ where: { projectId: project.uuid }, order: [['sortOrder', 'ASC']] }),
      this.getConfirmedInvestmentSums([project.uuid]),
    ]);
    const item = this.attachShareAvailability(project.toJSON() as any, confirmedMap.get(project.uuid) || 0);
    item.owner = owner
      ? {
          id: owner.id,
          uuid: owner.uuid,
          name: owner.name,
          email: owner.email,
          phone: owner.phone,
          role: owner.role,
          status: owner.status,
        }
      : null;
    if (!item.owner && (project.creatorName || project.creatorEmail)) {
      item.owner = {
        name: project.creatorName,
        email: project.creatorEmail,
        phone: project.creatorPhone,
        companyName: project.companyName,
        role: 'project-owner',
        status: 'active',
      };
    }
    item.category = category ? { id: category.id, uuid: category.uuid, name: category.name, code: category.code } : null;
    item.documents = documents.map((doc) => {
      const document = doc.toJSON();
      if (typeof document.url === 'string' && document.url.startsWith('minio://')) {
        document.url = `/realbizpro/api/v1/share-project/public/projects/${item.uuid}/documents/${document.id}`;
      }
      return document;
    });
    item.images = images.map((img) => img.toJSON());
    if (typeof item.thumbnailUrl === 'string' && item.thumbnailUrl.startsWith('data:image')) {
      item.thumbnailUrl = `/realbizpro/api/v1/share-project/public/projects/${item.uuid}/thumbnail`;
    }
    return item;
  }

  async transition(uuid: string, reviewerId: number, nextStatus: ShareProjectStatus, reason?: string) {
    const project = await this.projectModel.findOne({ where: { uuid } });
    if (!project) throw new NotFoundException('Share Project not found');
    const updated = await this.sequelize.transaction(async (transaction) => {
      const fromStatus = project.status;
      if (nextStatus === ShareProjectStatus.REJECTED) {
        if (!reason?.trim()) throw new BadRequestException('Rejection reason is required');
        await this.reviewModel.create({ projectId: uuid, reviewedBy: reviewerId, decision: ShareProjectReviewDecision.REJECTED, reason: reason.trim() }, { transaction });
        await project.update({ status: ShareProjectStatus.REJECTED, rejectionReason: reason.trim() }, { transaction });
      } else if (nextStatus === ShareProjectStatus.APPROVED) {
        if (project.status !== ShareProjectStatus.PENDING) throw new BadRequestException('Only pending projects can be approved');
        await this.reviewModel.create({ projectId: uuid, reviewedBy: reviewerId, decision: ShareProjectReviewDecision.APPROVED }, { transaction });
        await project.update({ status: ShareProjectStatus.APPROVED }, { transaction });
      } else if (nextStatus === ShareProjectStatus.PUBLISHED) {
        if (
          project.status !== ShareProjectStatus.APPROVED &&
          project.status !== ShareProjectStatus.UNPUBLISHED &&
          project.status !== ShareProjectStatus.PUBLISH_REQUESTED
        ) {
          throw new BadRequestException('Only approved, unpublished, or publish-requested projects can be published');
        }
        await project.update({ status: ShareProjectStatus.PUBLISHED, publishedAt: new Date() }, { transaction });
      } else if (nextStatus === ShareProjectStatus.UNPUBLISHED) {
        if (project.status !== ShareProjectStatus.PUBLISHED) throw new BadRequestException('Only published projects can be unpublished');
        await project.update({ status: ShareProjectStatus.UNPUBLISHED }, { transaction });
      }
      await this.historyModel.create({ projectId: uuid, fromStatus, toStatus: nextStatus, changedBy: reviewerId, note: reason || undefined }, { transaction });
      this.clearPublicCache();
      return project.reload({ transaction });
    });

    // Notify Project Creator / Owner via Email asynchronously (non-blocking)
    if (nextStatus === ShareProjectStatus.PUBLISHED) {
      void this.notifyOrgFollowersOnPublish(project).catch((err) =>
        console.error('Failed to notify org followers:', err),
      );
    }
    void (async () => {
      try {
        let recipientEmail = project.creatorEmail;
        let recipientName = project.creatorName;
        if (!recipientEmail && project.ownerId) {
          const owner = await this.shareUserModel.findByPk(project.ownerId);
          if (owner) {
            recipientEmail = owner.email;
            recipientName = recipientName || owner.name;
          }
        }
        if (recipientEmail) {
          const statusLabel = nextStatus === ShareProjectStatus.PUBLISHED ? 'Published' : nextStatus === ShareProjectStatus.APPROVED ? 'Approved' : nextStatus === ShareProjectStatus.REJECTED ? 'Rejected' : nextStatus;
          const statusColor = nextStatus === ShareProjectStatus.APPROVED || nextStatus === ShareProjectStatus.PUBLISHED ? '#059669' : nextStatus === ShareProjectStatus.REJECTED ? '#e11d48' : '#475569';
          await this.emailService.sendMail({
            to: recipientEmail,
            subject: `[RealBiz Pro] Project ${statusLabel}: ${project.name}`,
            html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
                <div style="border-bottom: 2px solid #10b981; padding-bottom: 16px; margin-bottom: 20px;">
                  <h2 style="color: #0f172a; margin: 0; font-size: 20px;">RealBiz Pro - Project Status Update</h2>
                </div>
                <p style="color: #334155; font-size: 15px;">Hello <strong>${recipientName || 'Project Creator'}</strong>,</p>
                <p style="color: #334155; font-size: 14px; line-height: 1.6;">
                  Your project <strong>${project.name}</strong> has been updated to:
                </p>
                <div style="background: #f8fafc; border-left: 4px solid ${statusColor}; padding: 16px; border-radius: 6px; margin: 20px 0;">
                  <p style="margin: 0 0 8px 0; font-size: 14px; color: #64748b;">Status: <strong style="color: ${statusColor}; font-size: 16px; text-transform: uppercase;">${statusLabel}</strong></p>
                  <p style="margin: 0 0 8px 0; font-size: 14px; color: #64748b;">Project Code: <strong style="color: #0f172a;">${project.code || updated.uuid}</strong></p>
                  ${reason ? `<p style="margin: 8px 0 0 0; font-size: 14px; color: #e11d48;"><strong>Decision Note / Reason:</strong> ${reason}</p>` : ''}
                </div>
                <p style="color: #64748b; font-size: 13px; margin-top: 24px; border-top: 1px solid #e2e8f0; padding-top: 16px;">
                  Thank you for choosing RealBiz Pro. If you have any questions, please contact our support team.
                </p>
              </div>
            `,
          });
        }
      } catch (mailError) {
        console.error('Failed to send project status email:', mailError);
      }
    })();
    return updated;
  }

  async softDelete(uuid: string, deletedBy: number) {
    const project = await this.projectModel.findOne({ where: { uuid } });
    if (!project) throw new NotFoundException('Share Project not found');
    await project.destroy();
    await this.historyModel.create({ projectId: uuid, fromStatus: project.status, toStatus: project.status, changedBy: deletedBy, note: 'Project soft deleted' });
    return { message: 'Project soft deleted successfully' };
  }

  async restore(uuid: string) {
    const project = await this.projectModel.findOne({ where: { uuid }, paranoid: false });
    if (!project || !project.deletedAt) throw new NotFoundException('Deleted Share Project not found');
    await project.restore();
    return project.reload();
  }

  async adminTrash(page = 1, limit = 10) {
    const { rows, count } = await this.projectModel.findAndCountAll({
      where: { deletedAt: { [Op.ne]: null } },
      attributes: this.lightweightProjectAttributes(),
      paranoid: false,
      limit,
      offset: (page - 1) * limit,
      order: [['deletedAt', 'DESC']],
    });
    return {
      data: rows,
      meta: { total: count, page, limit, totalPages: Math.ceil(count / limit) },
    };
  }

  async publicCreateProject(dto: PublicCreateShareProjectDto, projectVideo?: Express.Multer.File) {
    await this.ensureCategory(dto.categoryId);
    let owner = await this.shareUserModel.findOne({ where: { email: dto.creatorEmail } });
    if (!owner) {
      const password = dto.creatorPassword || (Math.random().toString(36).slice(-8) + 'Ab1!');
      owner = await this.shareUserModel.create({
        name: dto.creatorName,
        email: dto.creatorEmail,
        phone: dto.creatorPhone,
        passwordHash: await argon2.hash(password),
        role: ShareUserRole.OWNER,
        status: ShareUserStatus.PENDING,
        emailVerified: false,
      } as any);
    }
    const videoDocument = projectVideo
      ? await this.storeProjectVideo(projectVideo, owner.id)
      : undefined;
    const assetsDto = videoDocument
      ? { ...dto, documents: [...(dto.documents || []), videoDocument] }
      : dto;
    const transaction = await this.sequelize.transaction();
    let project: ShareProject;
    try {
      const approxSize = dto.approxSizeSqFt !== undefined ? Number(dto.approxSizeSqFt) : null;
      const perSqFt = dto.perSqFtRate !== undefined ? Number(dto.perSqFtRate) : null;
      const approxCost =
        dto.totalApproxCost !== undefined
          ? Number(dto.totalApproxCost)
          : approxSize && perSqFt
            ? Math.round(approxSize * perSqFt * 100) / 100
            : null;

      project = await this.projectModel.create({
        ownerId: owner.id,
        categoryId: dto.categoryId,
        name: dto.name,
        description: dto.description,
        location: dto.location,
        totalInvestmentAmount: dto.totalInvestmentAmount.toString(),
        totalShares: dto.totalShares,
        bookedShares: this.normalizeBookedShares(dto.totalShares, dto.bookedShares),
        pricePerShare: dto.pricePerShare.toString(),
        minimumInvestment: dto.minimumInvestment.toString(),
        expectedAnnualReturn: dto.expectedAnnualReturn?.toString(),
        startDate: dto.startDate,
        endDate: dto.endDate,
        thumbnailUrl: dto.thumbnailUrl || dto.images?.[0]?.url || null,
        status: ShareProjectStatus.PENDING,
        submittedAt: new Date(),
        code: this.generateCode('SP', dto.name),
        creatorName: dto.creatorName,
        creatorEmail: dto.creatorEmail,
        creatorPhone: dto.creatorPhone,
        companyName: dto.companyName || (dto.userType === 'community' ? 'Community Cooperative' : undefined),
        userType: dto.userType || null,
        nidNumber: dto.nidNumber || null,
        profession: dto.profession || null,
        designation: dto.designation || null,
        memberCount: dto.memberCount || null,
        communityRegNo: dto.communityRegNo || null,
        communityPurpose: dto.communityPurpose || null,
        businessType: dto.businessType || null,
        tradeLicenseNo: dto.tradeLicenseNo || null,
        tinBinNo: dto.tinBinNo || null,
        websiteUrl: dto.websiteUrl || null,
        socialLink: dto.socialLink || null,
        officeAddress: dto.officeAddress || null,
        approxSizeSqFt: approxSize !== null ? approxSize.toString() : null,
        perSqFtRate: perSqFt !== null ? perSqFt.toString() : null,
        totalApproxCost: approxCost !== null ? approxCost.toString() : null,
        landSize: dto.landSize?.trim() || null,
        proposedFlats: dto.proposedFlats !== undefined ? Number(dto.proposedFlats) : null,
        apartmentsPerFloor: dto.apartmentsPerFloor !== undefined ? Number(dto.apartmentsPerFloor) : null,
        landFacing: dto.landFacing?.trim() || null,
        cornerPlot: dto.cornerPlot?.trim() || null,
        nearbyFacilities: dto.nearbyFacilities?.trim() || null,
        handoverDate: dto.handoverDate?.trim() || null,
      } as any, { transaction });
    await this.syncAssets(project.uuid, assetsDto, transaction);
    await transaction.commit();
    this.clearPublicCache();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
    void this.emailService.sendMail({
      to: dto.creatorEmail,
      subject: `[RealBiz Pro] Project Submitted: ${project.name} (${(project as any).code})`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
          <div style="border-bottom: 2px solid #10b981; padding-bottom: 16px; margin-bottom: 20px;">
            <h2 style="color: #0f172a; margin: 0; font-size: 20px;">Project Submission Received</h2>
          </div>
          <p style="color: #334155; font-size: 15px;">Hello <strong>${dto.creatorName}</strong>,</p>
          <p style="color: #334155; font-size: 14px; line-height: 1.6;">
            Your project <strong>${project.name}</strong> has been successfully submitted and is currently pending review by Admin.
          </p>
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 16px; border-radius: 8px; margin: 20px 0;">
            <p style="margin: 0 0 6px 0; font-size: 14px; color: #64748b;">Project Code: <strong style="color: #0f172a;">${(project as any).code}</strong></p>
            <p style="margin: 0 0 6px 0; font-size: 14px; color: #64748b;">Total Investment Target: <strong style="color: #059669;">৳${Number(dto.totalInvestmentAmount).toLocaleString()}</strong></p>
            <p style="margin: 0; font-size: 14px; color: #64748b;">Total Shares: <strong style="color: #0f172a;">${dto.totalShares}</strong></p>
          </div>
          <p style="color: #64748b; font-size: 13px; margin-top: 24px; border-top: 1px solid #e2e8f0; padding-top: 16px;">
            You will receive an email notification as soon as your project is reviewed and approved.
          </p>
        </div>
      `,
    }).catch((createMailErr) => {
      console.error('Failed to send project submission email:', createMailErr);
    });
    return project.toJSON();
  }

  async publicInvestmentRequest(dto: PublicInvestmentRequestDto) {
    if (!Number.isInteger(dto.quantity) || dto.quantity < 1) throw new BadRequestException('Share quantity must be a positive integer');
    const project = await this.projectModel.findOne({ where: { uuid: dto.projectUuid, status: ShareProjectStatus.PUBLISHED } });
    if (!project) throw new NotFoundException('Published Share Project not found');
    const confirmedMap = await this.getConfirmedInvestmentSums([project.uuid]);
    const availableShares = Math.max(
      0,
      Number(project.totalShares || 0) - Number(project.bookedShares || 0) - (confirmedMap.get(project.uuid) || 0),
    );
    if (dto.quantity > availableShares) throw new BadRequestException('Requested quantity exceeds available project shares');
    let investor = await this.shareUserModel.findOne({ where: { [Op.or]: [{ email: dto.email }, ...(dto.phone ? [{ phone: dto.phone }] : [])] } });
    if (!investor) {
      const password = dto.password || (Math.random().toString(36).slice(-8) + 'Xy9#');
      investor = await this.shareUserModel.create({
        name: dto.name, email: dto.email, phone: dto.phone, passwordHash: await argon2.hash(password),
        role: ShareUserRole.OWNER, status: ShareUserStatus.PENDING, emailVerified: false,
      } as any);
    }
    const sharePrice = Number(project.pricePerShare);
    const shareValue = sharePrice * dto.quantity;
    const serviceFee = Math.round(shareValue * 0.01 * 100) / 100;
    const isOrg = dto.investorType === 'ORGANIZATION';
    const investorDisplayName = isOrg && dto.organizationName
      ? `${dto.organizationName} (${dto.organizationRepresentativeName || dto.name || 'Representative'}${dto.organizationDesignation ? `, ${dto.organizationDesignation}` : ''})`
      : dto.name;
    const investmentCode = this.generateInvestmentCode(
      isOrg ? (dto.organizationName || dto.name || 'OR') : (dto.name || 'IN'),
      dto.phone || dto.organizationPhone || '',
    );
    const investment = await this.investmentModel.create({
      projectId: project.uuid,
      investorId: investor.id,
      code: investmentCode,
      investorName: investorDisplayName,
      investorEmail: dto.email,
      investorPhone: dto.phone,
      quantity: dto.quantity,
      sharePrice: sharePrice.toFixed(2),
      shareValue: shareValue.toFixed(2),
      serviceFee: serviceFee.toFixed(2),
      totalAmount: (shareValue + serviceFee).toFixed(2),
      status: ShareProjectInvestmentStatus.PREPARED,
    } as any);

    // 1. Send confirmation email to investor
    try {
      const sharePriceNum = Number(sharePrice);
      const totalAmountNum = shareValue + serviceFee;

      await this.emailService.sendMail({
        to: dto.email,
        subject: `[RealBiz Pro] Investment Request Received - ${project.name} (${(investment as any).code})`,
        html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
            <div style="border-bottom: 2px solid #10b981; padding-bottom: 16px; margin-bottom: 20px;">
              <h2 style="color: #0f172a; margin: 0; font-size: 20px;">Investment Request Confirmation</h2>
            </div>
            <p style="color: #334155; font-size: 15px;">Dear <strong>${dto.name}</strong>,</p>
            <p style="color: #334155; font-size: 14px; line-height: 1.6;">
              Thank you for submitting your investment request for <strong>${project.name}</strong>. Your request has been received and is currently pending review by Admin.
            </p>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 18px; border-radius: 8px; margin: 20px 0;">
              <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                <tr>
                  <td style="padding: 6px 0; color: #64748b;">Investment Tracking Code:</td>
                  <td style="padding: 6px 0; font-weight: bold; color: #0f172a; text-align: right;">${(investment as any).code}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; color: #64748b;">Project:</td>
                  <td style="padding: 6px 0; font-weight: bold; color: #0f172a; text-align: right;">${project.name}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; color: #64748b;">Quantity (Shares):</td>
                  <td style="padding: 6px 0; font-weight: bold; color: #0f172a; text-align: right;">${dto.quantity}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; color: #64748b;">Price Per Share:</td>
                  <td style="padding: 6px 0; font-weight: bold; color: #0f172a; text-align: right;">৳${sharePriceNum.toLocaleString()}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; color: #64748b;">Total Amount:</td>
                  <td style="padding: 6px 0; font-weight: bold; color: #059669; text-align: right; font-size: 16px;">৳${totalAmountNum.toLocaleString()}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; color: #64748b;">Status:</td>
                  <td style="padding: 6px 0; font-weight: bold; color: #d97706; text-align: right;">Pending Admin Approval</td>
                </tr>
              </table>
            </div>
            <p style="color: #334155; font-size: 14px; line-height: 1.6;">
              You can track your investments anytime without login using your email (<strong>${dto.email}</strong>) or tracking code on our portal.
            </p>
            <p style="color: #64748b; font-size: 13px; margin-top: 24px; border-top: 1px solid #e2e8f0; padding-top: 16px;">
              Regards,<br><strong>RealBiz Pro Investment Portal</strong>
            </p>
          </div>
        `,
      });
    } catch (mailError) {
      console.error('Failed to send investment request confirmation email to investor:', mailError);
    }

    // 2. Also notify project creator of new investment request
    try {
      let creatorEmail = project.creatorEmail;
      if (!creatorEmail && project.ownerId) {
        const owner = await this.shareUserModel.findByPk(project.ownerId);
        creatorEmail = owner?.email;
      }
      if (creatorEmail) {
        await this.emailService.sendMail({
          to: creatorEmail,
          subject: `[RealBiz Pro] New Investment Request for ${project.name}`,
          html: `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
              <h3 style="color: #0f172a; margin-top: 0;">New Investment Received</h3>
              <p style="color: #334155; font-size: 14px;">An investor (<strong>${dto.name}</strong>, ${dto.email}) has requested <strong>${dto.quantity} shares</strong> (Total: ৳${(shareValue + serviceFee).toLocaleString()}) for your project <strong>${project.name}</strong>.</p>
              <p style="color: #64748b; font-size: 13px;">Investment Code: <strong>${(investment as any).code}</strong></p>
            </div>
          `,
        });
      }
    } catch (creatorMailErr) {
      console.error('Failed to notify project creator of investment:', creatorMailErr);
    }

    return investment;
  }

  // ==================== PUBLIC CONTACT / INQUIRY ====================
  // Saves the landing-page inquiry form (name/phone/email/address/message)
  // into share_project_inquiries AND sends it as an email via SMTP
  // (nodemailer, MAIL_* env). No mailer module is registered here — the
  // transport is created directly from ConfigService so this stays inside
  // the share-project module. The row is saved first, so an SMTP failure
  // never loses the inquiry; success is returned when the inquiry is
  // saved (emailSent tells whether the mail also went out), and an error
  // is thrown only when both saving and emailing failed.
  private escapeHtml(value: string) {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private mailEnv(key: string): string | undefined {
    return (
      this.configService?.get<string>(key) ??
      process.env[key] ??
      undefined
    );
  }

  async sendContactInquiry(dto: ContactInquiryDto) {
    const name = dto.name.trim();
    const phone = dto.phone.trim();
    const email = dto.email.trim();
    const address = dto.address?.trim() || '';
    const message = dto.message?.trim() || '';

    // Save FIRST (share_project_inquiries, raw-SQL table created in
    // onModuleInit) so the submission is never lost even if the email
    // fails — the admin can always see it in the dashboard. The email
    // below is unchanged in content; only its failure handling changed:
    // a failed email no longer discards the inquiry.
    let saved = false;
    let inquiryUuid: string | null = null;
    try {
      inquiryUuid = randomUUID();
      await this.sequelize.query(
        `INSERT INTO share_project_inquiries
           (uuid, name, phone, email, address, message, status, submitted_at)
         VALUES (:uuid, :name, :phone, :email, :address, :message, 'pending', NOW())`,
        {
          replacements: { uuid: inquiryUuid, name, phone, email, address, message },
        },
      );
      saved = true;
    } catch (err) {
      console.error('Failed to save contact inquiry:', err);
    }

    const host = this.mailEnv('MAIL_HOST');
    const port = Number(this.mailEnv('MAIL_PORT') || 587);
    const user = this.mailEnv('MAIL_USER');
    const pass = this.mailEnv('MAIL_PASSWORD');
    const from = this.mailEnv('MAIL_DEFAULT_EMAIL');
    const to = this.mailEnv('CONTACT_RECIPIENT_EMAIL') || from;

    let emailSent = false;
    if (!host || !user || !pass || !from || !to) {
      console.error(
        'Contact inquiry email not configured (MAIL_HOST, MAIL_PORT, MAIL_USER, MAIL_PASSWORD, MAIL_DEFAULT_EMAIL, CONTACT_RECIPIENT_EMAIL). Inquiry saved, email skipped.',
      );
    } else {
      const secure =
        this.mailEnv('MAIL_SECURE') === 'true' || port === 465;
      const transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: { user, pass },
        requireTLS: this.mailEnv('MAIL_REQUIRE_TLS') === 'true',
      });

      const fieldRows: Array<[string, string]> = [
        ['নাম / Name', name],
        ['ফোন / Phone', phone],
        ['ইমেইল / Email', email],
        ['ঠিকানা / Address', address || '—'],
        ['বার্তা / Message', message || '—'],
      ];
      const htmlRows = fieldRows
        .map(
          ([label, value]) =>
            `<tr><td style="padding:8px 0;color:#64748b;vertical-align:top;width:170px;">${label}</td><td style="padding:8px 0;font-weight:600;color:#0f172a;">${this.escapeHtml(value).replace(/\n/g, '<br>')}</td></tr>`,
        )
        .join('');
      const textBody = fieldRows
        .map(([label, value]) => `${label}: ${value}`)
        .join('\n');

      try {
        await transporter.sendMail({
          from: `"Share Project" <${from}>`,
          to,
          replyTo: email,
          subject: `[Share Project] নতুন অনুসন্ধান — ${name}`,
          text: `Share Project-এ নতুন অনুসন্ধান এসেছে।\n\n${textBody}`,
          html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
            <div style="border-bottom: 2px solid #10b981; padding-bottom: 16px; margin-bottom: 20px;">
              <h2 style="color: #0f172a; margin: 0; font-size: 20px;">Share Project — নতুন অনুসন্ধান</h2>
            </div>
            <p style="color: #334155; font-size: 14px; line-height: 1.6;">ওয়েবসাইটের অনুসন্ধান ফর্ম থেকে একটি নতুন বার্তা এসেছে।</p>
            <table style="width: 100%; border-collapse: collapse; font-size: 14px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 16px;">${htmlRows}</table>
            <p style="color: #64748b; font-size: 13px; margin-top: 24px; border-top: 1px solid #e2e8f0; padding-top: 16px;">উত্তর দিতে sender-এর ইমেইলে reply করুন।</p>
          </div>
        `,
        });
        emailSent = true;
      } catch (err) {
        console.error('Failed to send contact inquiry email:', err);
      }
    }

    // Honest outcome: the inquiry counts as received when it is saved
    // and visible to the admin, even if the notification email failed.
    // Only when BOTH saving and emailing failed is this an error.
    if (!saved && !emailSent) {
      throw new InternalServerErrorException(
        'Failed to send your message. Please try again later.',
      );
    }

    return {
      success: true,
      saved,
      emailSent,
      inquiryUuid,
      message: emailSent
        ? 'Your inquiry has been sent. Our team will contact you soon.'
        : 'Your inquiry has been received. Our team will contact you soon.',
    };
  }

  // ==================== ADMIN INQUIRIES ====================
  // Stored submissions from the landing-page inquiry form
  // (share_project_inquiries — raw-SQL table created in onModuleInit,
  // same pattern as share_project_views / share_project_favorites).
  // Denying only changes the status; the row is never deleted.

  private mapInquiryRow(row: {
    id: number;
    uuid: string;
    name: string;
    phone: string;
    email: string;
    address: string | null;
    message: string | null;
    status: string;
    submitted_at: Date | string;
    decided_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }) {
    return {
      id: Number(row.id),
      uuid: row.uuid,
      name: row.name,
      phone: row.phone,
      email: row.email,
      address: row.address || '',
      message: row.message || '',
      status: row.status,
      submittedAt: row.submitted_at
        ? new Date(row.submitted_at).toISOString()
        : null,
      decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    };
  }

  async listAdminInquiries(status?: string) {
    const filter = String(status || '').trim().toLowerCase();
    if (filter && !['pending', 'approved', 'denied'].includes(filter)) {
      throw new BadRequestException('status must be "pending", "approved" or "denied"');
    }
    const rows = await this.sequelize.query<{
      id: number;
      uuid: string;
      name: string;
      phone: string;
      email: string;
      address: string | null;
      message: string | null;
      status: string;
      submitted_at: Date | string;
      decided_at: Date | string | null;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `SELECT id, uuid, name, phone, email, address, message, status,
              submitted_at, decided_at, created_at, updated_at
       FROM share_project_inquiries
       ${filter ? `WHERE status = :status` : ''}
       ORDER BY submitted_at DESC
       LIMIT 100`,
      { replacements: filter ? { status: filter } : {}, type: QueryTypes.SELECT },
    );
    return {
      data: rows.map((row) => this.mapInquiryRow(row)),
      meta: { total: rows.length, page: 1, limit: 100, totalPages: 1 },
    };
  }

  async decideAdminInquiry(uuid: string, status: string) {
    const decision = String(status || '').trim().toLowerCase();
    if (decision !== 'approved' && decision !== 'denied') {
      throw new BadRequestException('status must be "approved" or "denied"');
    }
    const rows = await this.sequelize.query<{
      id: number;
      uuid: string;
      name: string;
      phone: string;
      email: string;
      address: string | null;
      message: string | null;
      status: string;
      submitted_at: Date | string;
      decided_at: Date | string | null;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `SELECT id, uuid, name, phone, email, address, message, status,
              submitted_at, decided_at, created_at, updated_at
       FROM share_project_inquiries
       WHERE uuid = :uuid`,
      { replacements: { uuid }, type: QueryTypes.SELECT },
    );
    if (!rows[0]) {
      throw new NotFoundException('Inquiry not found');
    }
    // Deny does NOT delete: it only sets status='denied' + decided_at.
    await this.sequelize.query(
      `UPDATE share_project_inquiries
       SET status = :status, decided_at = NOW(), updated_at = NOW()
       WHERE uuid = :uuid`,
      { replacements: { uuid, status: decision } },
    );
    const fresh = await this.sequelize.query<{
      id: number;
      uuid: string;
      name: string;
      phone: string;
      email: string;
      address: string | null;
      message: string | null;
      status: string;
      submitted_at: Date | string;
      decided_at: Date | string | null;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `SELECT id, uuid, name, phone, email, address, message, status,
              submitted_at, decided_at, created_at, updated_at
       FROM share_project_inquiries
       WHERE uuid = :uuid`,
      { replacements: { uuid }, type: QueryTypes.SELECT },
    );
    return this.mapInquiryRow(fresh[0]);
  }

  async reviewInvestment(uuid: string, reviewerId: number, approved: boolean, reason?: string) {
    const investment = await this.investmentModel.findOne({ where: { uuid } });
    if (!investment) throw new NotFoundException('Investment request not found');
    if (investment.status !== ShareProjectInvestmentStatus.PREPARED) {
      throw new BadRequestException('Only prepared investment requests can be reviewed');
    }
    if (!approved && !reason?.trim()) {
      throw new BadRequestException('Rejection reason is required');
    }

    await investment.update({
      status: approved ? ShareProjectInvestmentStatus.CONFIRMED : ShareProjectInvestmentStatus.CANCELLED,
    });

    // Send review & creator emails asynchronously (non-blocking)
    void (async () => {
      const project = await this.projectModel.findOne({
        where: { uuid: investment.projectId },
        attributes: ['uuid', 'name', 'creatorEmail', 'ownerId'],
      });
      const projectName = project?.name || 'Share Project';

      let recipientEmail = investment.investorEmail;
      if (!recipientEmail && investment.investorId) {
        const investor = await this.shareUserModel.findByPk(investment.investorId, { attributes: ['email'] });
        recipientEmail = investor?.email;
      }

      if (recipientEmail) {
        try {
          const statusTitle = approved ? 'Investment Approved & Confirmed' : 'Investment Request Rejected';
          const statusColor = approved ? '#059669' : '#e11d48';

          await this.emailService.sendMail({
            to: recipientEmail,
            subject: `[RealBiz Pro] ${statusTitle} - ${projectName} (${investment.code || ''})`,
            html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
                <div style="border-bottom: 2px solid ${statusColor}; padding-bottom: 16px; margin-bottom: 20px;">
                  <h2 style="color: #0f172a; margin: 0; font-size: 20px;">${statusTitle}</h2>
                </div>
                <p style="color: #334155; font-size: 15px;">Dear <strong>${investment.investorName || 'Investor'}</strong>,</p>
                <p style="color: #334155; font-size: 14px; line-height: 1.6;">
                  Your investment request for <strong>${projectName}</strong> has been officially <strong>${approved ? 'APPROVED & CONFIRMED' : 'REJECTED'}</strong> by Admin.
                </p>
                <div style="background: #f8fafc; border-left: 4px solid ${statusColor}; padding: 18px; border-radius: 8px; margin: 20px 0;">
                  <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                    <tr>
                      <td style="padding: 6px 0; color: #64748b;">Investment Code:</td>
                      <td style="padding: 6px 0; font-weight: bold; color: #0f172a; text-align: right;">${investment.code || ''}</td>
                    </tr>
                    <tr>
                      <td style="padding: 6px 0; color: #64748b;">Project:</td>
                      <td style="padding: 6px 0; font-weight: bold; color: #0f172a; text-align: right;">${projectName}</td>
                    </tr>
                    <tr>
                      <td style="padding: 6px 0; color: #64748b;">Shares Quantity:</td>
                      <td style="padding: 6px 0; font-weight: bold; color: #0f172a; text-align: right;">${investment.quantity}</td>
                    </tr>
                    <tr>
                      <td style="padding: 6px 0; color: #64748b;">Total Amount:</td>
                      <td style="padding: 6px 0; font-weight: bold; color: #059669; text-align: right; font-size: 16px;">৳${Number(investment.totalAmount).toLocaleString()}</td>
                    </tr>
                    <tr>
                      <td style="padding: 6px 0; color: #64748b;">Status:</td>
                      <td style="padding: 6px 0; font-weight: bold; color: ${statusColor}; text-align: right; text-transform: uppercase;">${approved ? 'Confirmed' : 'Cancelled'}</td>
                    </tr>
                    ${!approved && reason ? `
                    <tr>
                      <td style="padding: 8px 0 0 0; color: #e11d48;" colspan="2"><strong>Decision Note / Reason:</strong> ${reason}</td>
                    </tr>
                    ` : ''}
                  </table>
                </div>
                <p style="color: #64748b; font-size: 13px; margin-top: 24px; border-top: 1px solid #e2e8f0; padding-top: 16px;">
                  Thank you for investing with RealBiz Pro. You can view your portfolio anytime on our portal.
                </p>
              </div>
            `,
          });
        } catch (mailError) {
          console.error('Failed to send investment review email to investor:', mailError);
        }
      }

      if (approved && project) {
        try {
          let creatorEmail = project.creatorEmail;
          if (!creatorEmail && project.ownerId) {
            const owner = await this.shareUserModel.findByPk(project.ownerId, { attributes: ['email'] });
            creatorEmail = owner?.email;
          }
          if (creatorEmail) {
            await this.emailService.sendMail({
              to: creatorEmail,
              subject: `[RealBiz Pro] Investment Confirmed for ${projectName}`,
              html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
                  <h3 style="color: #059669; margin-top: 0;">Investment Confirmed!</h3>
                  <p style="color: #334155; font-size: 14px;">An investment of <strong>${investment.quantity} shares</strong> (Total: ৳${Number(investment.totalAmount).toLocaleString()}) for your project <strong>${projectName}</strong> has been approved by Admin.</p>
                  <p style="color: #64748b; font-size: 13px;">Investment Code: <strong>${investment.code || ''}</strong></p>
                </div>
              `,
            });
          }
        } catch (creatorMailErr) {
          console.error('Failed to notify project creator of approved investment:', creatorMailErr);
        }
      }
    })();

    return investment;
  }

  async publicStats() {
    const [liveProjects, [invRow]] = await Promise.all([
      this.projectModel.count({ where: { status: ShareProjectStatus.PUBLISHED } }),
      this.sequelize.query(
        `SELECT
           COUNT(DISTINCT COALESCE(NULLIF(LOWER(investor_email), ''), NULLIF(investor_phone, ''), investor_id::text))::int AS active_shareholders,
           COALESCE(SUM(total_amount), 0)::numeric AS total_collected,
           COALESCE(SUM(quantity), 0)::int AS total_shares_sold
         FROM share_project_investments
         WHERE status = :status AND deleted_at IS NULL`,
        {
          replacements: { status: ShareProjectInvestmentStatus.CONFIRMED },
          type: 'SELECT' as any,
        },
      ) as unknown as Promise<Array<{ active_shareholders: number; total_collected: string | number; total_shares_sold: number }>>,
    ]);
    return {
      activeShareholders: Number(invRow?.active_shareholders || 0),
      liveProjects: Number(liveProjects || 0),
      totalCollected: Number(invRow?.total_collected || 0),
      totalSharesSold: Number(invRow?.total_shares_sold || 0),
    };
  }

  async publicList(page = 1, limit = 10) {
    const cacheKey = `${page}_${limit}`;
    const now = Date.now();
    const cached = this.publicListCache.get(cacheKey);
    if (cached && cached.expiry > now) {
      return cached.data;
    }

    const { rows, count } = await this.projectModel.findAndCountAll({
      where: { status: ShareProjectStatus.PUBLISHED },
      attributes: [
        'id',
        'uuid',
        'code',
        'name',
        'location',
        'pricePerShare',
        'totalShares',
        'bookedShares',
        'expectedAnnualReturn',
        'startDate',
        'endDate',
        'approxSizeSqFt',
        'perSqFtRate',
        'totalApproxCost',
        'landSize',
        'proposedFlats',
        'apartmentsPerFloor',
        'landFacing',
        'cornerPlot',
        'nearbyFacilities',
        'handoverDate',
        'description',
        'status',
        'categoryId',
        'publishedAt',
        [
          this.sequelize.literal(`CASE 
            WHEN thumbnail_url IS NULL THEN '' 
            WHEN thumbnail_url LIKE 'data:image%' THEN CONCAT('/realbizpro/api/v1/share-project/public/projects/', uuid, '/thumbnail')
            ELSE thumbnail_url 
          END`),
          'thumbnailUrl',
        ],
      ],
      limit,
      offset: (page - 1) * limit,
      order: [['publishedAt', 'DESC']],
    });
    const categoryIds = [...new Set(rows.map((row) => row.categoryId))];
    const projectUuids = rows.map((r) => r.uuid);
    const [categories, confirmedMap, projectImages] = await Promise.all([
      categoryIds.length ? this.categoryModel.findAll({ where: { id: categoryIds } }) : Promise.resolve([]),
      this.getConfirmedInvestmentSums(projectUuids),
      projectUuids.length
        ? this.imageModel.findAll({
            where: { projectId: projectUuids },
            attributes: [
              'id',
              'uuid',
              'projectId',
              'altText',
              'sortOrder',
              [
                Sequelize.literal(
                  `CASE WHEN url LIKE 'data:%' THEN CONCAT('/realbizpro/api/v1/share-project/public/projects/', project_uuid, '/images/', id) ELSE url END`,
                ),
                'url',
              ],
            ],
            order: [['sortOrder', 'ASC']],
            raw: true,
          })
        : Promise.resolve([]),
    ]);
    const imagesByProject = new Map<string, any[]>();
    for (const img of projectImages as any[]) {
      const list = imagesByProject.get(img.projectId) || [];
      list.push(img);
      imagesByProject.set(img.projectId, list);
    }
    const categoryById = new Map(categories.map((category) => [category.id, { id: category.id, uuid: category.uuid, name: category.name, code: category.code }]));
    const data = rows.map((row) => {
      const item = this.attachShareAvailability(row.toJSON() as any, confirmedMap.get(row.uuid) || 0);
      item.category = categoryById.get(row.categoryId) || null;
      if (typeof item.thumbnailUrl === 'string' && item.thumbnailUrl.startsWith('data:image')) {
        item.thumbnailUrl = `/realbizpro/api/v1/share-project/public/projects/${item.uuid}/thumbnail`;
      }
      item.images = imagesByProject.get(row.uuid) || [];
      return item;
    });
    const result = { data, meta: { total: count, page, limit, totalPages: Math.ceil(count / limit) } };
    this.publicListCache.set(cacheKey, { data: result, expiry: now + 60_000 });
    return result;
  }

  async getProjectThumbnailBuffer(uuid: string): Promise<{ buffer: Buffer | null; contentType: string }> {
    const project = await this.projectModel.findOne({ where: { uuid }, attributes: ['thumbnailUrl'] });
    const thumb = project?.thumbnailUrl;
    if (!thumb) return { buffer: null, contentType: '' };
    if (thumb.startsWith('data:image/')) {
      const match = thumb.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (match) {
        return {
          buffer: Buffer.from(match[2], 'base64'),
          contentType: match[1],
        };
      }
    }
    return { buffer: null, contentType: '' };
  }

  async publicOne(uuid: string) {
    const now = Date.now();
    const cached = this.publicProjectCache.get(uuid);
    if (cached && cached.expiry > now) {
      return cached.data;
    }

    const project = await this.projectModel.findOne({
      where: { uuid, status: ShareProjectStatus.PUBLISHED },
      attributes: this.lightweightProjectAttributes(),
    });
    if (!project) throw new NotFoundException('Published Share Project not found');

    const [category, documents, images, confirmedMap] = await Promise.all([
      this.categoryModel.findByPk(project.categoryId, { attributes: ['id', 'uuid', 'name', 'code'] }),
      this.documentModel.findAll({
        where: { projectId: project.uuid },
        attributes: [
          'id',
          'uuid',
          'title',
          'fileType',
          [
            Sequelize.literal(
              `CASE WHEN url LIKE 'data:%' OR url LIKE 'minio://%' THEN CONCAT('/realbizpro/api/v1/share-project/public/projects/', project_uuid, '/documents/', id) ELSE url END`,
            ),
            'url',
          ],
        ],
        order: [['createdAt', 'ASC']],
        raw: true,
      }),
      this.imageModel.findAll({
        where: { projectId: project.uuid },
        attributes: [
          'id',
          'uuid',
          'altText',
          'sortOrder',
          [
            Sequelize.literal(
              `CASE WHEN url LIKE 'data:%' THEN CONCAT('/realbizpro/api/v1/share-project/public/projects/', project_uuid, '/images/', id) ELSE url END`,
            ),
            'url',
          ],
        ],
        order: [['sortOrder', 'ASC']],
        raw: true,
      }),
      this.getConfirmedInvestmentSums([project.uuid]),
    ]);

    const item = this.attachShareAvailability(project.toJSON() as any, confirmedMap.get(project.uuid) || 0);
    item.category = category ? { id: category.id, uuid: category.uuid, name: category.name, code: category.code } : null;
    item.documents = documents;
    item.images = images;
    if (typeof item.thumbnailUrl === 'string' && item.thumbnailUrl.startsWith('data:image')) {
      item.thumbnailUrl = `/realbizpro/api/v1/share-project/public/projects/${item.uuid}/thumbnail`;
    }

    // In-memory cache for 5 minutes
    this.publicProjectCache.set(uuid, { data: item, expiry: now + 300_000 });
    return item;
  }

  async publicPortfolio(query?: { email?: string; phone?: string; code?: string }) {
    const where: any = {};
    const orConditions: any[] = [];
    const searchVal = (query?.email || query?.phone || query?.code || '').trim();

    if (searchVal) {
      orConditions.push({ code: searchVal });
      orConditions.push({ investorEmail: searchVal });
      orConditions.push({ investorPhone: searchVal });

      const matchedUsers = await this.shareUserModel.findAll({
        where: {
          [Op.or]: [
            { email: searchVal },
            { phone: searchVal },
          ],
        },
        attributes: ['id'],
      });
      if (matchedUsers.length > 0) {
        orConditions.push({ investorId: { [Op.in]: matchedUsers.map((u) => u.id) } });
      }
    }

    if (orConditions.length > 0) {
      where[Op.or] = orConditions;
    }

    const investments = await this.investmentModel.findAll({
      where,
      limit: 100,
      order: [['createdAt', 'DESC']],
    });

    const projectUuids = [...new Set(investments.map((row) => row.projectId))];
    const projects = projectUuids.length ? await this.projectModel.findAll({
      where: { uuid: { [Op.in]: projectUuids } },
      attributes: ['uuid', 'name', 'location', 'status', 'thumbnailUrl', 'pricePerShare'],
    }) : [];
    const projectByUuid = new Map(projects.map((project) => [project.uuid, project]));

    const rows = investments.map((row) => {
      const project = projectByUuid.get(row.projectId);
      return {
        uuid: row.uuid,
        code: row.code,
        projectUuid: row.projectId,
        projectName: project?.name || '',
        location: project?.location || '',
        thumbnailUrl: project?.thumbnailUrl || '',
        investorName: row.investorName || '',
        quantity: row.quantity,
        sharePrice: row.sharePrice,
        shareValue: row.shareValue,
        serviceFee: row.serviceFee,
        totalAmount: row.totalAmount,
        status: row.status,
        createdAt: row.createdAt,
      };
    });

    return {
      investments: rows,
      shares: rows.filter((r) => r.status === ShareProjectInvestmentStatus.CONFIRMED || r.status === ShareProjectInvestmentStatus.PREPARED),
      payments: [],
      profits: [],
      reports: [],
    };
  }

  async categoryList(activeOnly = false) {
    const cacheKey = activeOnly ? 'active' : 'all';
    const now = Date.now();
    const cached = this.categoryListCache.get(cacheKey);
    if (cached && cached.expiry > now) {
      return cached.data;
    }

    const where: any = activeOnly ? { isActive: true } : {};
    const categories = await this.categoryModel.findAll({ where, order: [['name', 'ASC']] });
    this.categoryListCache.set(cacheKey, { data: categories, expiry: now + 60_000 });
    return categories;
  }
  async createCategory(dto: CreateShareProjectCategoryDto) {
    this.clearPublicCache();
    return this.categoryModel.create(dto as any);
  }
  async updateCategory(uuid: string, dto: UpdateShareProjectCategoryDto) {
    const category = await this.categoryModel.findOne({ where: { uuid } });
    if (!category) throw new NotFoundException('Share Project category not found');
    await category.update(dto);
    this.clearPublicCache();
    return category;
  }
  async deleteCategory(uuid: string) {
    const category = await this.categoryModel.findOne({ where: { uuid } });
    if (!category) throw new NotFoundException('Share Project category not found');
    await category.destroy();
    this.clearPublicCache();
    return { message: 'Category deleted successfully' };
  }

  async softDeleteInvestment(uuid: string) {
    const investment = await this.investmentModel.findOne({ where: { uuid } });
    if (!investment) throw new NotFoundException('Investment not found');
    await investment.destroy();
    return { message: 'Investment soft-deleted successfully' };
  }

  async restoreInvestment(uuid: string) {
    const investment = await this.investmentModel.findOne({ where: { uuid }, paranoid: false });
    if (!investment) throw new NotFoundException('Investment not found');
    await investment.restore();
    return { message: 'Investment restored successfully' };
  }

  publicLocations(search?: string) {
    if (!search?.trim()) {
      return {
        totalDivisions: BANGLADESH_DIVISIONS.length,
        totalDistricts: ALL_BANGLADESH_DISTRICTS.length,
        divisions: BANGLADESH_DIVISIONS,
        districts: ALL_BANGLADESH_DISTRICTS,
      };
    }
    const term = search.trim().toLowerCase();
    const filteredDistricts = ALL_BANGLADESH_DISTRICTS.filter(
      (d) =>
        d.name.toLowerCase().includes(term) ||
        d.bnName.toLowerCase().includes(term) ||
        d.divisionName.toLowerCase().includes(term),
    );
    return {
      totalDivisions: BANGLADESH_DIVISIONS.length,
      totalDistricts: filteredDistricts.length,
      divisions: BANGLADESH_DIVISIONS,
      districts: filteredDistricts,
    };
  }

  async getUserCompareList(userId: number) {
    const compares = await this.compareModel.findAll({
      where: { userId },
      order: [['createdAt', 'DESC']],
      limit: 4,
    });
    if (!compares.length) {
      return [];
    }
    const projectUuids = compares.map((c) => c.projectId);
    const [projects, confirmedMap] = await Promise.all([
      this.projectModel.findAll({
        where: { uuid: projectUuids },
        attributes: this.lightweightProjectAttributes(),
      }),
      this.getConfirmedInvestmentSums(projectUuids),
    ]);
    const categoryIds = [...new Set(projects.map((p) => p.categoryId).filter(Boolean))];
    const [categories, images] = await Promise.all([
      categoryIds.length ? this.categoryModel.findAll({ where: { id: categoryIds } }) : Promise.resolve([]),
      this.imageModel.findAll({
        where: { projectId: projectUuids },
        attributes: [
          'id',
          'uuid',
          'projectId',
          'altText',
          'sortOrder',
          [
            Sequelize.literal(
              `CASE WHEN url LIKE 'data:%' THEN CONCAT('/realbizpro/api/v1/share-project/public/projects/', project_uuid, '/images/', id) ELSE url END`,
            ),
            'url',
          ],
        ],
        order: [['sortOrder', 'ASC']],
        raw: true,
      }),
    ]);
    const categoryById = new Map(categories.map((c) => [c.id, c.toJSON()]));

    const imagesByProject = new Map<string, any[]>();
    for (const img of images as any[]) {
      const list = imagesByProject.get(img.projectId) || [];
      list.push(img);
      imagesByProject.set(img.projectId, list);
    }

    // Preserve order of compare selection & clean up stale rows for deleted projects
    const projectMap = new Map(projects.map((p) => [p.uuid, p]));
    const staleCompareIds: number[] = [];
    const result = [];
    for (const c of compares) {
      const p = projectMap.get(c.projectId);
      if (!p) {
        staleCompareIds.push(c.id);
        continue;
      }
      const item = this.attachShareAvailability(p.toJSON() as any, confirmedMap.get(p.uuid) || 0);
      item.category = categoryById.get(p.categoryId) || null;
      item.images = imagesByProject.get(p.uuid) || [];
      if (typeof item.thumbnailUrl === 'string' && item.thumbnailUrl.startsWith('data:image')) {
        item.thumbnailUrl = `/realbizpro/api/v1/share-project/public/projects/${item.uuid}/thumbnail`;
      }
      result.push(item);
    }
    if (staleCompareIds.length > 0) {
      await this.compareModel.destroy({ where: { id: staleCompareIds }, force: true });
    }
    return result;
  }

  async toggleProjectCompare(userId: number, projectUuid: string) {
    if (!projectUuid) throw new BadRequestException('Project UUID is required');
    const existing = await this.compareModel.findOne({
      where: { userId, projectId: projectUuid },
    });

    if (existing) {
      await existing.destroy({ force: true });
      const list = await this.getUserCompareList(userId);
      return { action: 'removed', projectUuid, list };
    }

    const activeList = await this.getUserCompareList(userId);
    if (activeList.length >= 4) {
      throw new BadRequestException('একসাথে সর্বোচ্চ ৪টি প্রজেক্ট তুলনা করা যাবে। (Maximum 4 projects allowed in comparison)');
    }

    const project = await this.projectModel.findOne({ where: { uuid: projectUuid } });
    if (!project) throw new NotFoundException('Project not found');

    await this.compareModel.create({
      userId,
      projectId: projectUuid,
    });

    const list = await this.getUserCompareList(userId);
    return { action: 'added', projectUuid, list };
  }

  async removeProjectCompare(userId: number, projectUuid: string) {
    await this.compareModel.destroy({
      where: { userId, projectId: projectUuid },
      force: true,
    });
    const list = await this.getUserCompareList(userId);
    return { action: 'removed', projectUuid, list };
  }

  async clearUserCompare(userId: number) {
    await this.compareModel.destroy({
      where: { userId },
      force: true,
    });
    return { action: 'cleared', list: [] };
  }

  // =========================================================================
  // Buyer View Logs, Favorites & Owner Interested Leads
  // =========================================================================

  async recordProjectView(
    projectUuid: string,
    dto: RecordProjectViewDto,
    authUser?: { id?: number; name?: string; email?: string; phone?: string },
    ipAddress?: string,
    userAgent?: string,
  ) {
    const project = await this.projectModel.findOne({
      where: { uuid: projectUuid },
      attributes: ['uuid'],
    });
    if (!project) throw new NotFoundException('Share Project not found');

    let viewerId: number | null = authUser?.id ? Number(authUser.id) : null;
    let viewerName = dto.viewerName?.trim() || authUser?.name || null;
    let viewerEmail = dto.viewerEmail?.trim() || authUser?.email || null;
    let viewerPhone = dto.viewerPhone?.trim() || authUser?.phone || null;

    if (viewerId && (!viewerName || !viewerEmail)) {
      const user = await this.shareUserModel.findByPk(viewerId, {
        attributes: ['id', 'name', 'email', 'phone'],
      });
      if (user) {
        viewerName = viewerName || user.name || null;
        viewerEmail = viewerEmail || user.email || null;
        viewerPhone = viewerPhone || user.phone || null;
      }
    }

    const visitorKey = viewerId
      ? `user:${viewerId}`
      : viewerEmail
        ? `email:${viewerEmail.toLowerCase()}`
        : dto.visitorKey?.trim() || (ipAddress ? `ip:${ipAddress}` : 'guest:anonymous');

    const now = new Date();
    await this.viewModel.create({
      projectId: projectUuid,
      viewerId,
      viewerName: viewerName || 'Guest Buyer',
      viewerEmail,
      viewerPhone,
      visitorKey,
      ipAddress: ipAddress || null,
      userAgent: userAgent ? userAgent.slice(0, 480) : null,
      viewedAt: now,
    });

    return { recorded: true, viewedAt: now.toISOString() };
  }

  async toggleProjectFavorite(userId: number, projectUuid: string) {
    if (!projectUuid) throw new BadRequestException('Project UUID is required');
    const existing = await this.favoriteModel.findOne({
      where: { userId, projectId: projectUuid },
    });
    if (existing) {
      await existing.destroy({ force: true });
      return { favorited: false, projectUuid };
    }

    const [project, user] = await Promise.all([
      this.projectModel.findOne({ where: { uuid: projectUuid }, attributes: ['uuid'] }),
      this.shareUserModel.findByPk(userId, { attributes: ['id', 'name', 'email', 'phone'] }),
    ]);
    if (!project) throw new NotFoundException('Share Project not found');

    await this.favoriteModel.create({
      projectId: projectUuid,
      userId,
      userName: user?.name || null,
      userEmail: user?.email || null,
      userPhone: user?.phone || null,
    });

    return { favorited: true, projectUuid };
  }

  async getFavoriteStatus(userId: number, projectUuid: string) {
    const existing = await this.favoriteModel.findOne({
      where: { userId, projectId: projectUuid },
      attributes: ['id'],
    });
    return { favorited: !!existing, projectUuid };
  }

  async getUserFavorites(userId: number) {
    const favs = await this.favoriteModel.findAll({
      where: { userId },
      order: [['createdAt', 'DESC']],
    });
    if (!favs.length) return [];
    const uuids = favs.map((f) => f.projectId);
    const projects = await this.projectModel.findAll({
      where: { uuid: { [Op.in]: uuids } },
      attributes: this.lightweightProjectAttributes(),
    });
    const projectMap = new Map(projects.map((p) => [p.uuid, p]));
    return favs
      .map((f) => ({
        uuid: f.uuid,
        projectUuid: f.projectId,
        createdAt: f.createdAt,
        project: projectMap.get(f.projectId) || null,
      }))
      .filter((x) => !!x.project);
  }

  private groupViewsByUserAndProject(
    views: ShareProjectView[],
    projectMap: Map<string, any>,
    favorites: ShareProjectFavorite[],
  ) {
    const favSet = new Set(
      favorites.map((f) => `${f.projectId}::${f.userId || (f.userEmail || '').toLowerCase()}`),
    );
    const groups = new Map<string, {
      key: string;
      projectUuid: string;
      projectName: string;
      projectCode: string;
      projectLocation: string;
      allowOwnerLeadView: boolean;
      viewerId: number | null;
      viewerName: string;
      viewerEmail: string;
      viewerPhone: string;
      visitorKey: string;
      viewCount: number;
      isFavorited: boolean;
      firstViewedAt: Date;
      lastViewedAt: Date;
      timestamps: { viewedAt: Date; ipAddress: string | null }[];
    }>();

    for (const v of views) {
      const p = projectMap.get(v.projectId);
      const userKey = v.viewerId
        ? `user:${v.viewerId}`
        : v.viewerEmail
          ? `email:${v.viewerEmail.toLowerCase()}`
          : v.visitorKey || 'guest';
      const groupKey = `${v.projectId}::${userKey}`;
      const viewedAt = v.viewedAt || v.createdAt;
      const favMatch = v.viewerId
        ? favSet.has(`${v.projectId}::${v.viewerId}`)
        : v.viewerEmail
          ? favSet.has(`${v.projectId}::${v.viewerEmail.toLowerCase()}`)
          : false;

      const existing = groups.get(groupKey);
      if (!existing) {
        groups.set(groupKey, {
          key: groupKey,
          projectUuid: v.projectId,
          projectName: p?.name || 'Unknown Project',
          projectCode: p?.code || '',
          projectLocation: p?.location || '',
          allowOwnerLeadView: Boolean(p?.allowOwnerLeadView),
          viewerId: v.viewerId || null,
          viewerName: v.viewerName || 'Guest Buyer',
          viewerEmail: v.viewerEmail || '',
          viewerPhone: v.viewerPhone || '',
          visitorKey: userKey,
          viewCount: 1,
          isFavorited: favMatch,
          firstViewedAt: viewedAt,
          lastViewedAt: viewedAt,
          timestamps: [{ viewedAt, ipAddress: v.ipAddress || null }],
        });
      } else {
        existing.viewCount += 1;
        existing.isFavorited = existing.isFavorited || favMatch;
        if (new Date(viewedAt) > new Date(existing.lastViewedAt)) {
          existing.lastViewedAt = viewedAt;
        }
        if (new Date(viewedAt) < new Date(existing.firstViewedAt)) {
          existing.firstViewedAt = viewedAt;
        }
        if ((!existing.viewerName || existing.viewerName === 'Guest Buyer') && v.viewerName) {
          existing.viewerName = v.viewerName;
        }
        if (!existing.viewerEmail && v.viewerEmail) existing.viewerEmail = v.viewerEmail;
        if (!existing.viewerPhone && v.viewerPhone) existing.viewerPhone = v.viewerPhone;
        existing.timestamps.push({ viewedAt, ipAddress: v.ipAddress || null });
      }
    }

    return Array.from(groups.values()).sort(
      (a, b) => new Date(b.lastViewedAt).getTime() - new Date(a.lastViewedAt).getTime(),
    );
  }

  async adminProjectViews(projectUuid?: string) {
    const where: any = {};
    if (projectUuid) where.projectId = projectUuid;

    const [views, favorites] = await Promise.all([
      this.viewModel.findAll({
        where,
        order: [['viewedAt', 'DESC']],
        limit: 2000,
      }),
      this.favoriteModel.findAll({
        where: projectUuid ? { projectId: projectUuid } : {},
      }),
    ]);

    const projectUuids = [...new Set(views.map((v) => v.projectId))];
    const projects = projectUuids.length
      ? await this.projectModel.findAll({
          where: { uuid: { [Op.in]: projectUuids } },
          attributes: ['uuid', 'name', 'code', 'location', 'allowOwnerLeadView'],
          paranoid: false,
        })
      : [];
    const projectMap = new Map(projects.map((p) => [p.uuid, p]));

    return this.groupViewsByUserAndProject(views, projectMap, favorites);
  }

  async adminProjectFavorites(projectUuid?: string) {
    const where: any = {};
    if (projectUuid) where.projectId = projectUuid;

    const favs = await this.favoriteModel.findAll({
      where,
      order: [['createdAt', 'DESC']],
      limit: 1000,
    });

    const projectUuids = [...new Set(favs.map((f) => f.projectId))];
    const projects = projectUuids.length
      ? await this.projectModel.findAll({
          where: { uuid: { [Op.in]: projectUuids } },
          attributes: ['uuid', 'name', 'code', 'location', 'allowOwnerLeadView'],
          paranoid: false,
        })
      : [];
    const projectMap = new Map(projects.map((p) => [p.uuid, p]));

    return favs.map((f) => {
      const p = projectMap.get(f.projectId);
      return {
        uuid: f.uuid,
        projectUuid: f.projectId,
        projectName: p?.name || 'Unknown Project',
        projectCode: p?.code || '',
        projectLocation: p?.location || '',
        allowOwnerLeadView: Boolean(p?.allowOwnerLeadView),
        userId: f.userId,
        userName: f.userName || 'Buyer',
        userEmail: f.userEmail || '',
        userPhone: f.userPhone || '',
        favoritedAt: f.createdAt,
      };
    });
  }

  async setOwnerLeadPermit(projectUuid: string, allowOwnerLeadView: boolean) {
    const project = await this.projectModel.findOne({ where: { uuid: projectUuid } });
    if (!project) throw new NotFoundException('Share Project not found');
    await project.update({ allowOwnerLeadView } as any);
    return {
      uuid: project.uuid,
      allowOwnerLeadView: Boolean(project.allowOwnerLeadView),
    };
  }

  async adminUpdateProjectThumbnail(projectUuid: string, thumbnailUrl: string) {
    const project = await this.projectModel.findOne({ where: { uuid: projectUuid } });
    if (!project) throw new NotFoundException('Share Project not found');
    const cleanUrl = (thumbnailUrl || '').trim();
    await project.update({ thumbnailUrl: cleanUrl || null } as any);
    this.clearPublicCache();
    return {
      uuid: project.uuid,
      thumbnailUrl: cleanUrl.startsWith('data:image')
        ? `/realbizpro/api/v1/share-project/public/projects/${project.uuid}/thumbnail`
        : cleanUrl,
    };
  }

  async adminApplyDefaultImageToEmptyProjects(defaultImageUrl: string, categoryId?: number) {
    const cleanUrl = (defaultImageUrl || '').trim();
    if (!cleanUrl) throw new BadRequestException('Default image URL is required');
    const where: any = {
      [Op.or]: [{ thumbnailUrl: null }, { thumbnailUrl: '' }],
    };
    if (categoryId) {
      where.categoryId = categoryId;
    }
    const [affectedCount] = await this.projectModel.update(
      { thumbnailUrl: cleanUrl } as any,
      { where },
    );
    this.clearPublicCache();
    return { updatedCount: affectedCount };
  }

  async ownerUpdateProjectThumbnail(ownerId: number, projectUuid: string, thumbnailUrl: string) {
    const { email } = await this.getShareUserIdentity(ownerId);
    const ownerWhere = this.ownerProjectWhere(ownerId, email);
    const project = await this.projectModel.findOne({
      where: { [Op.and]: [{ uuid: projectUuid }, ownerWhere] },
    });
    if (!project) throw new NotFoundException('Share Project not found or access denied');
    const cleanUrl = (thumbnailUrl || '').trim();
    await project.update({ thumbnailUrl: cleanUrl || null } as any);
    this.clearPublicCache();
    return {
      uuid: project.uuid,
      thumbnailUrl: cleanUrl.startsWith('data:image')
        ? `/realbizpro/api/v1/share-project/public/projects/${project.uuid}/thumbnail`
        : cleanUrl,
    };
  }

  async ownerApplyDefaultImageToEmptyProjects(ownerId: number, defaultImageUrl: string) {
    const cleanUrl = (defaultImageUrl || '').trim();
    if (!cleanUrl) throw new BadRequestException('Default image URL is required');
    const { email } = await this.getShareUserIdentity(ownerId);
    const ownerWhere = this.ownerProjectWhere(ownerId, email);
    const [affectedCount] = await this.projectModel.update(
      { thumbnailUrl: cleanUrl } as any,
      {
        where: {
          [Op.and]: [
            ownerWhere,
            { [Op.or]: [{ thumbnailUrl: null }, { thumbnailUrl: '' }] },
          ],
        },
      },
    );
    this.clearPublicCache();
    return { updatedCount: affectedCount };
  }

  async ownerProjectInterestedLeads(ownerId: number, projectUuid: string) {
    const { email } = await this.getShareUserIdentity(ownerId);
    const ownerWhere = this.ownerProjectWhere(ownerId, email);
    const project = await this.projectModel.findOne({
      where: { [Op.and]: [{ uuid: projectUuid }, ownerWhere] },
      attributes: ['uuid', 'name', 'code', 'location', 'allowOwnerLeadView'],
    });
    if (!project) throw new NotFoundException('Share Project not found or access denied');

    if (!project.allowOwnerLeadView) {
      return {
        permitted: false,
        views: [],
        favorites: [],
      };
    }

    const [views, favorites] = await Promise.all([
      this.viewModel.findAll({
        where: { projectId: project.uuid },
        order: [['viewedAt', 'DESC']],
        limit: 1000,
      }),
      this.favoriteModel.findAll({
        where: { projectId: project.uuid },
        order: [['createdAt', 'DESC']],
      }),
    ]);

    const projectMap = new Map([[project.uuid, project]]);
    const groupedViews = this.groupViewsByUserAndProject(views, projectMap, favorites);

    return {
      permitted: true,
      views: groupedViews,
      favorites: favorites.map((f) => ({
        uuid: f.uuid,
        userId: f.userId,
        userName: f.userName || 'Buyer',
        userEmail: f.userEmail || '',
        userPhone: f.userPhone || '',
        favoritedAt: f.createdAt,
      })),
    };
  }

  async ownerAllInterestedLeads(ownerId: number) {
    const { user, email } = await this.getShareUserIdentity(ownerId);
    const ownerWhere = this.ownerProjectWhere(ownerId, email);

    const allOwnedProjects = await this.projectModel.findAll({
      where: ownerWhere,
      attributes: ['uuid', 'name', 'code', 'location', 'allowOwnerLeadView'],
    });

    const activePkg = await this.getUserActivePackage(ownerId, email || undefined);
    const hasPackageViewAccess = Boolean(activePkg?.canViewViewers || activePkg?.canViewComparers);
    const hasSellerWideAccess = Boolean(user?.allowLeadView) || hasPackageViewAccess;
    const permittedProjects = hasSellerWideAccess
      ? allOwnedProjects
      : allOwnedProjects.filter((p) => Boolean(p.allowOwnerLeadView));

    if (!permittedProjects.length) {
      return {
        hasSellerWideAccess,
        permittedProjectCount: 0,
        totalProjectCount: allOwnedProjects.length,
        leads: [],
      };
    }

    const permittedUuids = permittedProjects.map((p) => p.uuid);
    const projectMap = new Map(permittedProjects.map((p) => [p.uuid, p]));

    const [views, favorites, compares, investments] = await Promise.all([
      this.viewModel.findAll({
        where: { projectId: { [Op.in]: permittedUuids } },
        order: [['viewedAt', 'DESC']],
        limit: 3000,
      }),
      this.favoriteModel.findAll({
        where: { projectId: { [Op.in]: permittedUuids } },
        order: [['createdAt', 'DESC']],
      }),
      this.compareModel.findAll({
        where: { projectId: { [Op.in]: permittedUuids } },
        include: [{ model: this.shareUserModel, attributes: ['id', 'name', 'email', 'phone'], required: false }],
        order: [['createdAt', 'DESC']],
      }),
      this.investmentModel.findAll({
        where: { projectId: { [Op.in]: permittedUuids } },
        include: [{ model: this.shareUserModel, attributes: ['id', 'name', 'email', 'phone'], required: false }],
        order: [['createdAt', 'DESC']],
      }),
    ]);

    type ProjectInvestmentSummary = {
      uuid: string;
      code: string;
      quantity: number;
      totalAmount: string;
      status: string;
      createdAt: Date;
    };

    type ProjectLeadDetail = {
      projectUuid: string;
      projectName: string;
      projectCode: string;
      projectLocation: string;
      viewCount: number;
      isFavorited: boolean;
      favoritedAt: Date | null;
      isCompared: boolean;
      comparedAt: Date | null;
      lastViewedAt: Date | null;
      timestamps: { viewedAt: Date; ipAddress: string | null }[];
      investments: ProjectInvestmentSummary[];
    };

    type BuyerLead = {
      buyerKey: string;
      buyerName: string;
      buyerEmail: string;
      buyerPhone: string;
      totalViews: number;
      totalFavorites: number;
      totalCompares: number;
      totalInvestments: number;
      totalProjectsCount: number;
      lastActivityAt: Date;
      projectsMap: Map<string, ProjectLeadDetail>;
    };

    const buyers = new Map<string, BuyerLead>();

    const ensureBuyer = (
      key: string,
      name?: string | null,
      bEmail?: string | null,
      phone?: string | null,
      activityDate?: Date,
    ) => {
      let b = buyers.get(key);
      if (!b) {
        b = {
          buyerKey: key,
          buyerName: name || 'Guest Buyer',
          buyerEmail: bEmail || '',
          buyerPhone: phone || '',
          totalViews: 0,
          totalFavorites: 0,
          totalCompares: 0,
          totalInvestments: 0,
          totalProjectsCount: 0,
          lastActivityAt: activityDate || new Date(0),
          projectsMap: new Map(),
        };
        buyers.set(key, b);
      } else {
        if ((!b.buyerName || b.buyerName === 'Guest Buyer' || b.buyerName === 'Buyer') && name) {
          b.buyerName = name;
        }
        if (!b.buyerEmail && bEmail) b.buyerEmail = bEmail;
        if (!b.buyerPhone && phone) b.buyerPhone = phone;
        if (activityDate && new Date(activityDate) > new Date(b.lastActivityAt)) {
          b.lastActivityAt = activityDate;
        }
      }
      return b;
    };

    const ensureProjectDetail = (b: BuyerLead, projectUuid: string): ProjectLeadDetail => {
      let pd = b.projectsMap.get(projectUuid);
      if (!pd) {
        const p = projectMap.get(projectUuid);
        pd = {
          projectUuid,
          projectName: p?.name || 'Unknown Project',
          projectCode: p?.code || '',
          projectLocation: p?.location || '',
          viewCount: 0,
          isFavorited: false,
          favoritedAt: null,
          isCompared: false,
          comparedAt: null,
          lastViewedAt: null,
          timestamps: [],
          investments: [],
        };
        b.projectsMap.set(projectUuid, pd);
      }
      return pd;
    };

    for (const v of views) {
      const key = v.viewerId
        ? `user:${v.viewerId}`
        : v.viewerEmail
          ? `email:${v.viewerEmail.toLowerCase()}`
          : v.visitorKey || 'guest';
      const viewedAt = v.viewedAt || v.createdAt;
      const b = ensureBuyer(key, v.viewerName, v.viewerEmail, v.viewerPhone, viewedAt);
      const pd = ensureProjectDetail(b, v.projectId);
      b.totalViews += 1;
      pd.viewCount += 1;
      if (!pd.lastViewedAt || new Date(viewedAt) > new Date(pd.lastViewedAt)) {
        pd.lastViewedAt = viewedAt;
      }
      pd.timestamps.push({ viewedAt, ipAddress: v.ipAddress || null });
    }

    for (const f of favorites) {
      const key = f.userId
        ? `user:${f.userId}`
        : f.userEmail
          ? `email:${f.userEmail.toLowerCase()}`
          : `fav:${f.uuid}`;
      const favAt = f.createdAt;
      const b = ensureBuyer(key, f.userName, f.userEmail, f.userPhone, favAt);
      const pd = ensureProjectDetail(b, f.projectId);
      if (!pd.isFavorited) {
        pd.isFavorited = true;
        pd.favoritedAt = favAt;
        b.totalFavorites += 1;
      }
    }

    for (const c of compares) {
      const key = c.userId ? `user:${c.userId}` : `cmp:${c.id}`;
      const cmpAt = c.createdAt;
      const b = ensureBuyer(key, c.user?.name, c.user?.email, c.user?.phone, cmpAt);
      const pd = ensureProjectDetail(b, c.projectId);
      if (!pd.isCompared) {
        pd.isCompared = true;
        pd.comparedAt = cmpAt;
        b.totalCompares += 1;
      }
    }

    for (const inv of investments) {
      const key = inv.investorId
        ? `user:${inv.investorId}`
        : inv.investorEmail
          ? `email:${inv.investorEmail.toLowerCase()}`
          : `inv:${inv.uuid}`;
      const invAt = inv.createdAt;
      const b = ensureBuyer(
        key,
        inv.investorName || inv.investor?.name,
        inv.investorEmail || inv.investor?.email,
        inv.investorPhone || inv.investor?.phone,
        invAt,
      );
      const pd = ensureProjectDetail(b, inv.projectId);
      b.totalInvestments += 1;
      pd.investments.push({
        uuid: inv.uuid,
        code: inv.code || '',
        quantity: Number(inv.quantity || 0),
        totalAmount: String(inv.totalAmount || '0'),
        status: inv.status,
        createdAt: invAt,
      });
    }

    const leads = Array.from(buyers.values())
      .map((b) => {
        const projects = Array.from(b.projectsMap.values()).sort((a, c) => {
          const tA = Math.max(
            a.lastViewedAt ? new Date(a.lastViewedAt).getTime() : 0,
            a.favoritedAt ? new Date(a.favoritedAt).getTime() : 0,
            a.comparedAt ? new Date(a.comparedAt).getTime() : 0,
            a.investments[0]?.createdAt ? new Date(a.investments[0].createdAt).getTime() : 0,
          );
          const tC = Math.max(
            c.lastViewedAt ? new Date(c.lastViewedAt).getTime() : 0,
            c.favoritedAt ? new Date(c.favoritedAt).getTime() : 0,
            c.comparedAt ? new Date(c.comparedAt).getTime() : 0,
            c.investments[0]?.createdAt ? new Date(c.investments[0].createdAt).getTime() : 0,
          );
          return tC - tA;
        });
        return {
          buyerKey: b.buyerKey,
          buyerName: b.buyerName,
          buyerEmail: b.buyerEmail,
          buyerPhone: b.buyerPhone,
          totalViews: b.totalViews,
          totalFavorites: b.totalFavorites,
          totalCompares: b.totalCompares,
          totalInvestments: b.totalInvestments,
          totalProjectsCount: projects.length,
          lastActivityAt: b.lastActivityAt,
          projects,
        };
      })
      .sort((a, b) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime());

    return {
      hasSellerWideAccess,
      permittedProjectCount: permittedProjects.length,
      totalProjectCount: allOwnedProjects.length,
      leads,
    };
  }

  async getDocumentAsset(projectUuid: string, docId: number) {
    const doc = await this.documentModel.findOne({
      where: { id: docId, projectId: projectUuid },
      attributes: ['id', 'title', 'fileType', 'url'],
    });
    if (!doc) throw new NotFoundException('Document not found');
    return doc.toJSON();
  }

  async getImageAsset(projectUuid: string, imgId: number) {
    const img = await this.imageModel.findOne({
      where: { id: imgId, projectId: projectUuid },
      attributes: ['id', 'altText', 'url'],
    });
    if (!img) throw new NotFoundException('Image not found');
    return img.toJSON();
  }

  async checkInvestorAccount(email?: string, phone?: string) {
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanPhone = (phone || '').trim();
    const conditions: any[] = [];
    if (cleanEmail) {
      conditions.push(Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('email')), cleanEmail));
    }
    if (cleanPhone) {
      conditions.push({ phone: cleanPhone });
    }
    if (!conditions.length) return { exists: false };
    const found = await this.shareUserModel.findOne({
      where: {
        userType: 'buyer',
        [Op.or]: conditions,
      },
      attributes: ['id', 'uuid', 'email', 'role', 'userType'],
    });
    return { exists: Boolean(found), role: found?.role || null };
  }

  async getOrganizationImageBuffer(ownerId: number, kind: 'logo' | 'cover') {
    const col = kind === 'logo' ? 'orgLogoUrl' : 'orgCoverUrl';
    const user = await this.shareUserModel.findByPk(ownerId, {
      attributes: [col],
      raw: true,
    });
    const raw = (user as any)?.[col] as string | undefined;
    if (!raw || /\/public\/organizations\/\d+\/(logo|cover)/.test(raw)) {
      return { buffer: null, contentType: null, redirectUrl: null };
    }
    if (raw.startsWith('data:image')) {
      const match = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!match) return { buffer: null, contentType: null, redirectUrl: null };
      return {
        buffer: Buffer.from(match[2], 'base64'),
        contentType: match[1],
        redirectUrl: null,
      };
    }
    return { buffer: null, contentType: null, redirectUrl: raw };
  }

  async publicTopOrganizations() {
    const now = Date.now();
    if (this.topOrgsCache && this.topOrgsCache.expiry > now) {
      return this.topOrgsCache.data;
    }
    const rows = (await this.sequelize.query(
      `
      SELECT
        p.owner_id AS "ownerId",
        COALESCE(NULLIF(MAX(u.profile->>'companyName'), ''), NULLIF(MAX(p.company_name), ''), MAX(u.name), 'Organization') AS "organizationName",
        COALESCE(NULLIF(MAX(u.profile->>'businessType'), ''), NULLIF(MAX(p.business_type), ''), 'Private Limited Company') AS "businessType",
        COALESCE(NULLIF(MAX(u.profile->>'website'), ''), NULLIF(MAX(p.website_url), ''), '') AS "websiteUrl",
        COALESCE(NULLIF(MAX(u.profile->>'facebookPage'), ''), NULLIF(MAX(p.social_link), ''), '') AS "socialLink",
        COALESCE(NULLIF(MAX(u.profile->>'officeAddress'), ''), NULLIF(MAX(p.office_address), ''), '') AS "officeAddress",
        CASE
          WHEN MAX(u.org_logo_url) LIKE 'data:image%'
            THEN '/realbizpro/api/v1/share-project/public/organizations/' || p.owner_id || '/logo?v=' || COALESCE(EXTRACT(EPOCH FROM MAX(u.updated_at))::bigint, 1)
          ELSE COALESCE(NULLIF(MAX(u.org_logo_url), ''), '/image/logo.jpeg')
        END AS "logoUrl",
        CASE
          WHEN MAX(u.org_cover_url) LIKE 'data:image%'
            THEN '/realbizpro/api/v1/share-project/public/organizations/' || p.owner_id || '/cover?v=' || COALESCE(EXTRACT(EPOCH FROM MAX(u.updated_at))::bigint, 1)
          ELSE COALESCE(NULLIF(MAX(u.org_cover_url), ''), '')
        END AS "coverUrl",
        COUNT(p.id)::int AS "publishedCount",
        COALESCE(MAX(f.cnt), 0)::int AS "followerCount"
      FROM share_projects p
      LEFT JOIN share_users u ON u.id = p.owner_id
      LEFT JOIN (
        SELECT organization_owner_id, COUNT(*)::int AS cnt
        FROM share_org_follows
        GROUP BY organization_owner_id
      ) f ON f.organization_owner_id = p.owner_id
      WHERE p.deleted_at IS NULL
        AND p.status = 'published'
        AND LOWER(COALESCE(p.user_type, '')) IN ('organization', 'organisation')
      GROUP BY p.owner_id
      ORDER BY "publishedCount" DESC, "followerCount" DESC
      LIMIT 24
      `,
      { type: 'SELECT' as any },
    )) as any[];
    const result = rows || [];
    this.topOrgsCache = { data: result, expiry: now + 15_000 };
    return result;
  }

  async publicOrganizationChannel(ownerId: number, viewerUserId?: number) {
    const now = Date.now();
    const cached = this.orgChannelCache.get(ownerId);
    if (cached && cached.expiry > now) {
      if (!viewerUserId) return cached.data;
      const [followRow] = (await this.sequelize.query(
        `SELECT bell_enabled FROM share_org_follows WHERE organization_owner_id = :ownerId AND follower_user_id = :viewerUserId LIMIT 1`,
        { replacements: { ownerId, viewerUserId }, type: 'SELECT' as any },
      )) as any[];
      return {
        ...cached.data,
        isFollowing: Boolean(followRow),
        bellEnabled: Boolean(followRow?.bell_enabled),
      };
    }

    const [user, projects, followerCountRows, followRows] = await Promise.all([
      this.shareUserModel.findByPk(ownerId, {
        attributes: [
          'id',
          'uuid',
          'name',
          'email',
          'phone',
          'profile',
          [
            Sequelize.literal(
              `CASE WHEN org_logo_url LIKE 'data:image%' THEN '/realbizpro/api/v1/share-project/public/organizations/' || id || '/logo?v=' || COALESCE(EXTRACT(EPOCH FROM updated_at)::bigint, 1) ELSE COALESCE(NULLIF(org_logo_url, ''), '/image/logo.jpeg') END`,
            ),
            'orgLogoUrl',
          ],
          [
            Sequelize.literal(
              `CASE WHEN org_cover_url LIKE 'data:image%' THEN '/realbizpro/api/v1/share-project/public/organizations/' || id || '/cover?v=' || COALESCE(EXTRACT(EPOCH FROM updated_at)::bigint, 1) ELSE COALESCE(NULLIF(org_cover_url, ''), '') END`,
            ),
            'orgCoverUrl',
          ],
        ],
        raw: true,
      }) as Promise<any>,
      this.projectModel.findAll({
        where: {
          ownerId,
          status: ShareProjectStatus.PUBLISHED,
          [Op.or]: [
            Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('user_type')), 'organization'),
            Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('user_type')), 'organisation'),
          ],
        },
        attributes: this.lightweightProjectAttributes(),
        order: [['publishedAt', 'DESC'], ['createdAt', 'DESC']],
      }),
      this.sequelize.query(
        `SELECT COUNT(*)::int AS cnt, COUNT(*) FILTER (WHERE bell_enabled = true)::int AS "bellCount" FROM share_org_follows WHERE organization_owner_id = :ownerId`,
        { replacements: { ownerId }, type: 'SELECT' as any },
      ) as Promise<any[]>,
      viewerUserId
        ? (this.sequelize.query(
            `SELECT bell_enabled FROM share_org_follows WHERE organization_owner_id = :ownerId AND follower_user_id = :viewerUserId LIMIT 1`,
            { replacements: { ownerId, viewerUserId }, type: 'SELECT' as any },
          ) as Promise<any[]>)
        : Promise.resolve([]),
    ]);

    if (!user) throw new NotFoundException('Organization not found');

    const catIds = Array.from(new Set(projects.map((p) => p.categoryId).filter(Boolean)));
    const cats = catIds.length
      ? await this.categoryModel.findAll({
          where: { id: { [Op.in]: catIds } },
          attributes: ['id', 'name', 'code'],
          raw: true,
        })
      : [];
    const catMap = new Map(cats.map((c: any) => [Number(c.id), c]));

    const followerCountRow = followerCountRows?.[0];
    const followRow = followRows?.[0];
    const isFollowing = Boolean(followRow);
    const bellEnabled = Boolean(followRow?.bell_enabled);

    const p = (user.profile as Record<string, any>) || {};
    const firstOrgProject = projects[0];
    const logoUrl = user.orgLogoUrl || '/image/logo.jpeg';
    const coverUrl = user.orgCoverUrl || '';

    const confirmedMap = await this.getConfirmedInvestmentSums(projects.map((proj) => proj.uuid));
    const basePayload = {
      ownerId: Number(user.id),
      ownerUuid: user.uuid,
      organizationName: p.companyName || firstOrgProject?.companyName || user.name || 'Organization',
      businessType: p.businessType || firstOrgProject?.businessType || 'Private Limited Company',
      websiteUrl: p.website || firstOrgProject?.websiteUrl || '',
      socialLink: p.facebookPage || firstOrgProject?.socialLink || '',
      officeAddress: p.officeAddress || firstOrgProject?.officeAddress || '',
      logoUrl,
      coverUrl,
      followerCount: Number(followerCountRow?.cnt || 0),
      bellCount: Number(followerCountRow?.bellCount || 0),
      isFollowing: false,
      bellEnabled: false,
      publishedCount: projects.length,
      projects: projects.map((proj) => {
        const j = this.attachShareAvailability(proj.toJSON() as any, confirmedMap.get(proj.uuid) || 0);
        j.category = catMap.get(Number(proj.categoryId)) || null;
        if (typeof j.thumbnailUrl === 'string' && j.thumbnailUrl.startsWith('data:image')) {
          j.thumbnailUrl = `/realbizpro/api/v1/share-project/public/projects/${j.uuid}/thumbnail`;
        }
        return j;
      }),
    };
    this.orgChannelCache.set(ownerId, { data: basePayload, expiry: now + 15_000 });
    return {
      ...basePayload,
      isFollowing,
      bellEnabled,
    };
  }

  async getOwnerOrganizationFollowers(ownerId: number) {
    const rows = (await this.sequelize.query(
      `SELECT
         f.follower_user_id AS id,
         u.uuid,
         u.name,
         u.email,
         u.phone,
         u.user_type AS "userType",
         f.bell_enabled AS "bellEnabled",
         f.created_at AS "followedAt"
       FROM share_org_follows f
       LEFT JOIN share_users u ON u.id = f.follower_user_id
       WHERE f.organization_owner_id = :ownerId
       ORDER BY f.created_at DESC
       LIMIT 200`,
      { replacements: { ownerId }, type: 'SELECT' as any },
    )) as any[];

    const followers = (rows || []).map((r) => ({
      id: Number(r.id || 0),
      uuid: r.uuid ? String(r.uuid) : '',
      name: String(r.name || 'User'),
      email: String(r.email || ''),
      phone: String(r.phone || ''),
      userType: String(r.userType || 'buyer'),
      bellEnabled: Boolean(r.bellEnabled),
      followedAt: r.followedAt ? String(r.followedAt) : '',
    }));

    const bellCount = followers.filter((f) => f.bellEnabled).length;
    return {
      followerCount: followers.length,
      bellCount,
      followers,
    };
  }

  async toggleOrganizationFollow(followerUserId: number, ownerId: number) {
    const [existing] = (await this.sequelize.query(
      `SELECT id, bell_enabled FROM share_org_follows WHERE organization_owner_id = :ownerId AND follower_user_id = :followerUserId LIMIT 1`,
      { replacements: { ownerId, followerUserId }, type: 'SELECT' as any },
    )) as any[];

    let isFollowing = false;
    let bellEnabled = false;
    if (existing) {
      await this.sequelize.query(
        `DELETE FROM share_org_follows WHERE organization_owner_id = :ownerId AND follower_user_id = :followerUserId`,
        { replacements: { ownerId, followerUserId } },
      );
      isFollowing = false;
      bellEnabled = false;
    } else {
      await this.sequelize.query(
        `INSERT INTO share_org_follows (organization_owner_id, follower_user_id, bell_enabled) VALUES (:ownerId, :followerUserId, true)`,
        { replacements: { ownerId, followerUserId } },
      );
      isFollowing = true;
      bellEnabled = true;
    }

    this.orgChannelCache.delete(ownerId);
    const [cntRow] = (await this.sequelize.query(
      `SELECT COUNT(*)::int AS cnt, COUNT(*) FILTER (WHERE bell_enabled = true)::int AS "bellCount" FROM share_org_follows WHERE organization_owner_id = :ownerId`,
      { replacements: { ownerId }, type: 'SELECT' as any },
    )) as any[];

    return {
      isFollowing,
      bellEnabled,
      followerCount: Number(cntRow?.cnt || 0),
      bellCount: Number(cntRow?.bellCount || 0),
    };
  }

  async toggleOrganizationBell(followerUserId: number, ownerId: number, bellEnabled: boolean) {
    const [existing] = (await this.sequelize.query(
      `SELECT id FROM share_org_follows WHERE organization_owner_id = :ownerId AND follower_user_id = :followerUserId LIMIT 1`,
      { replacements: { ownerId, followerUserId }, type: 'SELECT' as any },
    )) as any[];

    if (existing) {
      await this.sequelize.query(
        `UPDATE share_org_follows SET bell_enabled = :bellEnabled, updated_at = NOW() WHERE organization_owner_id = :ownerId AND follower_user_id = :followerUserId`,
        { replacements: { ownerId, followerUserId, bellEnabled: Boolean(bellEnabled) } },
      );
    } else {
      await this.sequelize.query(
        `INSERT INTO share_org_follows (organization_owner_id, follower_user_id, bell_enabled) VALUES (:ownerId, :followerUserId, :bellEnabled)`,
        { replacements: { ownerId, followerUserId, bellEnabled: Boolean(bellEnabled) } },
      );
    }
    this.orgChannelCache.delete(ownerId);
    const [cntRow] = (await this.sequelize.query(
      `SELECT COUNT(*)::int AS cnt, COUNT(*) FILTER (WHERE bell_enabled = true)::int AS "bellCount" FROM share_org_follows WHERE organization_owner_id = :ownerId`,
      { replacements: { ownerId }, type: 'SELECT' as any },
    )) as any[];
    return {
      isFollowing: true,
      bellEnabled: Boolean(bellEnabled),
      followerCount: Number(cntRow?.cnt || 0),
      bellCount: Number(cntRow?.bellCount || 0),
    };
  }

  async getOwnerFollowers(ownerId: number) {
    const rows = (await this.sequelize.query(
      `SELECT
         u.id,
         u.uuid,
         u.name,
         u.email,
         u.phone,
         u.user_type AS "userType",
         CASE
           WHEN u.org_logo_url LIKE 'data:image%' THEN CONCAT('/realbizpro/api/v1/share-project/public/organizations/', u.id, '/logo')
           ELSE COALESCE(NULLIF(u.org_logo_url, ''), '/image/logo.jpeg')
         END AS "avatarUrl",
         f.bell_enabled AS "bellEnabled",
         f.created_at AS "followedAt"
       FROM share_org_follows f
       INNER JOIN share_users u ON u.id = f.follower_user_id
       WHERE f.organization_owner_id = :ownerId
       ORDER BY f.created_at DESC`,
      { replacements: { ownerId }, type: 'SELECT' as any },
    )) as any[];

    const followers = (rows || []).map((r) => ({
      id: Number(r.id),
      uuid: String(r.uuid || ''),
      name: String(r.name || 'User'),
      email: String(r.email || ''),
      phone: String(r.phone || ''),
      userType: String(r.userType || 'buyer'),
      avatarUrl: String(r.avatarUrl || '/image/logo.jpeg'),
      bellEnabled: Boolean(r.bellEnabled),
      followedAt: r.followedAt ? String(r.followedAt) : null,
    }));

    return {
      followerCount: followers.length,
      bellCount: followers.filter((f) => f.bellEnabled).length,
      followers,
    };
  }

  private async notifyOrgFollowersOnPublish(project: any) {
    const orgType = String(project?.userType || '').toLowerCase();
    if (!['organization', 'organisation'].includes(orgType) || !project?.ownerId) return;

    const followers = (await this.sequelize.query(
      `SELECT follower_user_id FROM share_org_follows WHERE organization_owner_id = :ownerId AND bell_enabled = true`,
      { replacements: { ownerId: project.ownerId }, type: 'SELECT' as any },
    )) as any[];

    const orgName = project.companyName || project.creatorName || 'Organization';
    const title = `${orgName} published a new project`;
    const message = `"${project.name}" has just been published. Click to view project details.`;
    const link = `/projects/${project.uuid}`;

    // Notify bell-enabled followers AND the organization seller account
    const recipientIds = new Set<number>(followers.map((f) => Number(f.follower_user_id)));
    recipientIds.add(Number(project.ownerId));

    for (const uid of recipientIds) {
      await this.sequelize.query(
        `INSERT INTO share_user_notifications (user_id, title, message, link, type) VALUES (:userId, :title, :message, :link, 'org_project_published')`,
        { replacements: { userId: uid, title, message, link } },
      );
    }
  }

  async getUserNotifications(userId: number) {
    const rows = (await this.sequelize.query(
      `SELECT id, uuid, title, message, link, type, is_read AS "isRead", created_at AS "createdAt" FROM share_user_notifications WHERE user_id = :userId ORDER BY created_at DESC LIMIT 50`,
      { replacements: { userId }, type: 'SELECT' as any },
    )) as any[];
    const unreadCount = rows.filter((r) => !r.isRead).length;
    return { unreadCount, notifications: rows };
  }

  async getPublicSiteSettings() {
    const now = Date.now();
    if (this.siteSettingsCache && this.siteSettingsCache.expiry > now) {
      return this.siteSettingsCache.data;
    }
    const rows = (await this.sequelize.query(
      `SELECT key, value, EXTRACT(EPOCH FROM updated_at)::bigint AS ver, updated_at AS "updatedAt"
       FROM share_site_settings
       WHERE key IN ('hero_image_url', 'hero_slider_images', 'landing_hero_images', 'landing_hero_text', 'gallery_images', 'partner_logos', 'site_logo_url', 'contact_phone', 'contact_email', 'contact_address', 'contact_address_en', 'landing_section_colors', 'pricing_display_mode', 'projects_banner_image_url', 'intro_video', 'trusted_developer_image', 'experience_stats', 'testimonials', 'invest_intro_image', 'inquiry_image')`,
      { type: 'SELECT' as any },
    )) as any[];

    const map = new Map<string, { value: string; ver: string; updatedAt: string }>();
    for (const r of rows || []) {
      map.set(r.key, {
        value: String(r.value || ''),
        ver: String(r.ver || '1'),
        updatedAt: r.updatedAt ? String(r.updatedAt) : '',
      });
    }

    const resolveImg = (key: string, endpointPath: string, fallback: string) => {
      const entry = map.get(key);
      if (!entry?.value) return fallback;
      if (entry.value.startsWith('data:image')) {
        return `${endpointPath}?v=${entry.ver}`;
      }
      return entry.value;
    };

    // Uploaded site media is stored as minio://<key> (see
    // POST admin/site-settings/upload). The landing page cannot play a
    // minio:// URL, so expose it through the public media endpoint.
    const resolveSiteMedia = (raw: string) => {
      const s = String(raw || '').trim();
      if (!s) return '';
      if (s.startsWith('minio://')) {
        const key = s.slice('minio://'.length);
        return `/realbizpro/api/v1/share-project/public/site-settings/media?key=${encodeURIComponent(key)}`;
      }
      return s;
    };

    const heroImageUrl = resolveImg(
      'hero_image_url',
      '/realbizpro/api/v1/share-project/public/site-settings/hero-image',
      '/image/images1.jpg',
    );

    let heroSliderImages: string[] = [];
    const sliderEntry = map.get('hero_slider_images');
    if (sliderEntry?.value) {
      try {
        const parsed = JSON.parse(sliderEntry.value);
        if (Array.isArray(parsed)) {
          heroSliderImages = parsed
            .slice(0, 5)
            .map((item, idx) => {
              const s = String(item || '').trim();
              if (!s) return '';
              if (s.startsWith('data:image')) {
                return `/realbizpro/api/v1/share-project/public/site-settings/hero-slide/${idx}?v=${sliderEntry.ver}`;
              }
              return s;
            })
            .filter(Boolean);
        }
      } catch {
        heroSliderImages = [];
      }
    }
    if (heroSliderImages.length === 0) {
      heroSliderImages = [heroImageUrl];
    }

    let galleryImages: string[] = [];
    const galleryEntry = map.get('gallery_images');
    if (galleryEntry?.value) {
      try {
        const parsed = JSON.parse(galleryEntry.value);
        if (Array.isArray(parsed)) {
          galleryImages = parsed
            .slice(0, 12)
            .map((item, idx) => {
              const s = String(item || '').trim();
              if (!s) return '';
              if (s.startsWith('data:image')) {
                return `/realbizpro/api/v1/share-project/public/site-settings/gallery-image/${idx}?v=${galleryEntry.ver}`;
              }
              return s;
            })
            .filter(Boolean);
        }
      } catch {
        galleryImages = [];
      }
    }

    let partnerLogos: string[] = [];
    const partnerEntry = map.get('partner_logos');
    if (partnerEntry?.value) {
      try {
        const parsed = JSON.parse(partnerEntry.value);
        if (Array.isArray(parsed)) {
          partnerLogos = parsed
            .slice(0, 30)
            .map((item, idx) => {
              const s = String(item || '').trim();
              if (!s) return '';
              if (s.startsWith('data:image')) {
                return `/realbizpro/api/v1/share-project/public/site-settings/partner-logo/${idx}?v=${partnerEntry.ver}`;
              }
              return s;
            })
            .filter(Boolean);
        }
      } catch {
        partnerLogos = [];
      }
    }

    let experienceStats: Array<{ valueBn: string; valueEn: string; labelBn: string; labelEn: string }> = [];
    const experienceEntry = map.get('experience_stats');
    if (experienceEntry?.value) {
      try {
        const parsed = JSON.parse(experienceEntry.value);
        if (Array.isArray(parsed)) {
          experienceStats = parsed.slice(0, 4).map((item: any) => ({
            valueBn: typeof item?.valueBn === 'string' ? item.valueBn : '',
            valueEn: typeof item?.valueEn === 'string' ? item.valueEn : '',
            labelBn: typeof item?.labelBn === 'string' ? item.labelBn : '',
            labelEn: typeof item?.labelEn === 'string' ? item.labelEn : '',
          }));
        }
      } catch {
        experienceStats = [];
      }
    }

    let testimonials: Array<{
      nameBn: string;
      nameEn: string;
      roleBn: string;
      roleEn: string;
      quoteBn: string;
      quoteEn: string;
      rating: number;
      avatarGradient: string;
    }> = [];
    const testimonialsEntry = map.get('testimonials');
    if (testimonialsEntry?.value) {
      try {
        const parsed = JSON.parse(testimonialsEntry.value);
        if (Array.isArray(parsed)) {
          testimonials = parsed.slice(0, 6).map((item: any) => ({
            nameBn: typeof item?.nameBn === 'string' ? item.nameBn : '',
            nameEn: typeof item?.nameEn === 'string' ? item.nameEn : '',
            roleBn: typeof item?.roleBn === 'string' ? item.roleBn : '',
            roleEn: typeof item?.roleEn === 'string' ? item.roleEn : '',
            quoteBn: typeof item?.quoteBn === 'string' ? item.quoteBn : '',
            quoteEn: typeof item?.quoteEn === 'string' ? item.quoteEn : '',
            rating:
              typeof item?.rating === 'number' && Number.isFinite(item.rating)
                ? Math.min(5, Math.max(1, Math.round(item.rating)))
                : 5,
            avatarGradient: typeof item?.avatarGradient === 'string' ? item.avatarGradient : '',
          }));
        }
      } catch {
        testimonials = [];
      }
    }

    let landingSectionColors: Record<string, string> = {};
    const sectionColorsEntry = map.get('landing_section_colors');
    if (sectionColorsEntry?.value) {
      try {
        const parsed = JSON.parse(sectionColorsEntry.value);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string' && v.trim()) {
              landingSectionColors[k] = v.trim();
            }
          }
        }
      } catch {
        landingSectionColors = {};
      }
    }

    const rawDisplayMode = map.get('pricing_display_mode')?.value || 'both';
    const pricingDisplayMode = ['both', 'landing', 'pricing', 'none'].includes(rawDisplayMode)
      ? rawDisplayMode
      : 'both';

    let landingHeroImages: string[] = [];
    const landingHeroEntry = map.get('landing_hero_images');
    if (landingHeroEntry?.value) {
      try {
        const parsed = JSON.parse(landingHeroEntry.value);
        if (Array.isArray(parsed)) {
          landingHeroImages = parsed
            .slice(0, 5)
            .map((item, idx) => {
              const s = String(item || '').trim();
              if (!s) return '';
              if (s.startsWith('data:image')) {
                return `/realbizpro/api/v1/share-project/public/site-settings/landing-hero-slide/${idx}?v=${landingHeroEntry.ver}`;
              }
              return s;
            })
            .filter(Boolean);
        }
      } catch {
        landingHeroImages = [];
      }
    }

    let landingHeroText: {
      titleLine1Bn: string;
      titleLine1En: string;
      highlightBn: string;
      highlightEn: string;
      titleLine2Bn: string;
      titleLine2En: string;
    } | null = null;
    const landingHeroTextEntry = map.get('landing_hero_text');
    if (landingHeroTextEntry?.value) {
      try {
        const parsed = JSON.parse(landingHeroTextEntry.value);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          landingHeroText = {
            titleLine1Bn: typeof parsed.titleLine1Bn === 'string' ? parsed.titleLine1Bn : '',
            titleLine1En: typeof parsed.titleLine1En === 'string' ? parsed.titleLine1En : '',
            highlightBn: typeof parsed.highlightBn === 'string' ? parsed.highlightBn : '',
            highlightEn: typeof parsed.highlightEn === 'string' ? parsed.highlightEn : '',
            titleLine2Bn: typeof parsed.titleLine2Bn === 'string' ? parsed.titleLine2Bn : '',
            titleLine2En: typeof parsed.titleLine2En === 'string' ? parsed.titleLine2En : '',
          };
        }
      } catch {
        landingHeroText = null;
      }
    }

    const data = {
      heroImageUrl: heroSliderImages[0] || heroImageUrl,
      heroSliderImages,
      landingHeroImages,
      landingHeroText,
      galleryImages,
      partnerLogos,
      siteLogoUrl: resolveImg('site_logo_url', '/realbizpro/api/v1/share-project/public/site-settings/logo', '/image/logo.jpeg'),
      contactPhone: map.get('contact_phone')?.value || '01897621295',
      contactEmail: map.get('contact_email')?.value || 'malikana@gmail.com',
      contactAddress: map.get('contact_address')?.value || 'গুলশান-২, ঢাকা ১২১২, বাংলাদেশ',
      contactAddressEn: map.get('contact_address_en')?.value || 'Gulshan-2, Dhaka 1212, Bangladesh',
      landingSectionColors,
      pricingDisplayMode,
      projectsBannerImageUrl: resolveImg(
        'projects_banner_image_url',
        '/realbizpro/api/v1/share-project/public/site-settings/projects-banner-image',
        '/image/images1.jpg',
      ),
      introVideo: resolveSiteMedia(map.get('intro_video')?.value || ''),
      trustedDeveloperImage: resolveSiteMedia(map.get('trusted_developer_image')?.value || ''),
      investIntroImage: resolveSiteMedia(map.get('invest_intro_image')?.value || ''),
      inquiryImage: resolveSiteMedia(map.get('inquiry_image')?.value || ''),
      experienceStats,
      testimonials,
      updatedAt:
        galleryEntry?.updatedAt ||
        testimonialsEntry?.updatedAt ||
        map.get('projects_banner_image_url')?.updatedAt ||
        map.get('pricing_display_mode')?.updatedAt ||
        sectionColorsEntry?.updatedAt ||
        sliderEntry?.updatedAt ||
        map.get('hero_image_url')?.updatedAt ||
        map.get('site_logo_url')?.updatedAt ||
        undefined,
    };
    this.siteSettingsCache = { data, expiry: now + 30_000 };
    return data;
  }

  async getHeroSlideImageBuffer(index: number, settingKey = 'hero_slider_images') {
    const [row] = (await this.sequelize.query(
      `SELECT value FROM share_site_settings WHERE key = :settingKey LIMIT 1`,
      { replacements: { settingKey }, type: 'SELECT' as any },
    )) as any[];
    if (!row?.value) return { buffer: null, contentType: null, redirectUrl: '/image/images1.jpg' };
    try {
      const parsed = JSON.parse(String(row.value));
      const raw = Array.isArray(parsed) ? String(parsed[index] || '') : '';
      if (!raw) return { buffer: null, contentType: null, redirectUrl: '/image/images1.jpg' };
      if (raw.startsWith('data:image')) {
        const match = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (!match) return { buffer: null, contentType: null, redirectUrl: null };
        return { buffer: Buffer.from(match[2], 'base64'), contentType: match[1], redirectUrl: null };
      }
      return { buffer: null, contentType: null, redirectUrl: raw };
    } catch {
      return { buffer: null, contentType: null, redirectUrl: '/image/images1.jpg' };
    }
  }

  async getGalleryImageBuffer(index: number) {
    const [row] = (await this.sequelize.query(
      `SELECT value FROM share_site_settings WHERE key = 'gallery_images' LIMIT 1`,
      { type: 'SELECT' as any },
    )) as any[];
    if (!row?.value) return { buffer: null, contentType: null, redirectUrl: '/image/images1.jpg' };
    try {
      const parsed = JSON.parse(String(row.value));
      const raw = Array.isArray(parsed) ? String(parsed[index] || '') : '';
      if (!raw) return { buffer: null, contentType: null, redirectUrl: '/image/images1.jpg' };
      if (raw.startsWith('data:image')) {
        const match = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (!match) return { buffer: null, contentType: null, redirectUrl: null };
        return { buffer: Buffer.from(match[2], 'base64'), contentType: match[1], redirectUrl: null };
      }
      return { buffer: null, contentType: null, redirectUrl: raw };
    } catch {
      return { buffer: null, contentType: null, redirectUrl: '/image/images1.jpg' };
    }
  }

  async getPartnerLogoBuffer(index: number) {
    const [row] = (await this.sequelize.query(
      `SELECT value FROM share_site_settings WHERE key = 'partner_logos' LIMIT 1`,
      { type: 'SELECT' as any },
    )) as any[];
    if (!row?.value) return { buffer: null, contentType: null, redirectUrl: null };
    try {
      const parsed = JSON.parse(String(row.value));
      const raw = Array.isArray(parsed) ? String(parsed[index] || '') : '';
      if (!raw) return { buffer: null, contentType: null, redirectUrl: null };
      if (raw.startsWith('data:image')) {
        const match = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (!match) return { buffer: null, contentType: null, redirectUrl: null };
        return { buffer: Buffer.from(match[2], 'base64'), contentType: match[1], redirectUrl: null };
      }
      return { buffer: null, contentType: null, redirectUrl: raw };
    } catch {
      return { buffer: null, contentType: null, redirectUrl: null };
    }
  }

  async getSiteSettingImageBuffer(key: string, fallbackUrl: string) {
    const [row] = (await this.sequelize.query(
      `SELECT value FROM share_site_settings WHERE key = :key LIMIT 1`,
      { replacements: { key }, type: 'SELECT' as any },
    )) as any[];
    const raw = row?.value as string | undefined;
    if (!raw) return { buffer: null, contentType: null, redirectUrl: fallbackUrl };
    if (raw.startsWith('data:image')) {
      const match = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!match) return { buffer: null, contentType: null, redirectUrl: null };
      return {
        buffer: Buffer.from(match[2], 'base64'),
        contentType: match[1],
        redirectUrl: null,
      };
    }
    return { buffer: null, contentType: null, redirectUrl: raw };
  }

  async updateAdminSiteSettings(dto: {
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
  }) {
    if (dto.pricingDisplayMode !== undefined) {
      const mode = ['both', 'landing', 'pricing', 'none'].includes(String(dto.pricingDisplayMode))
        ? String(dto.pricingDisplayMode)
        : 'both';
      await this.sequelize.query(
        `INSERT INTO share_site_settings (key, value, updated_at)
         VALUES ('pricing_display_mode', :val, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        { replacements: { val: mode } },
      );
    }

    if (dto.landingSectionColors && typeof dto.landingSectionColors === 'object' && !Array.isArray(dto.landingSectionColors)) {
      const sanitized: Record<string, string> = {};
      for (const [k, v] of Object.entries(dto.landingSectionColors)) {
        const key = String(k || '').trim();
        const val = String(v || '').trim();
        if (key && /^#[0-9a-fA-F]{3,8}$|^rgb(a)?\([^)]+\)$/.test(val)) {
          sanitized[key] = val;
        }
      }
      if (Object.keys(sanitized).length === 0) {
        await this.sequelize.query(`DELETE FROM share_site_settings WHERE key = 'landing_section_colors'`);
      } else {
        await this.sequelize.query(
          `INSERT INTO share_site_settings (key, value, updated_at)
           VALUES ('landing_section_colors', :val, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          { replacements: { val: JSON.stringify(sanitized) } },
        );
      }
    }

    if (Array.isArray(dto.partnerLogos)) {
      let existingLogos: string[] = [];
      const [existingPartnerRow] = (await this.sequelize.query(
        `SELECT value FROM share_site_settings WHERE key = 'partner_logos' LIMIT 1`,
        { type: 'SELECT' as any },
      )) as any[];
      if (existingPartnerRow?.value) {
        try {
          const p = JSON.parse(String(existingPartnerRow.value));
          if (Array.isArray(p)) existingLogos = p.map((x) => String(x || ''));
        } catch {}
      }

      const resolvedLogos = dto.partnerLogos
        .slice(0, 30)
        .map((item) => {
          const s = String(item || '').trim();
          const m = s.match(/\/partner-logo\/(\d+)/);
          if (m && existingLogos[Number(m[1])]) {
            return existingLogos[Number(m[1])];
          }
          return s;
        })
        .filter(Boolean);

      if (resolvedLogos.length === 0) {
        await this.sequelize.query(`DELETE FROM share_site_settings WHERE key = 'partner_logos'`);
      } else {
        await this.sequelize.query(
          `INSERT INTO share_site_settings (key, value, updated_at)
           VALUES ('partner_logos', :val, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          { replacements: { val: JSON.stringify(resolvedLogos) } },
        );
      }
    }

    if (Array.isArray(dto.galleryImages)) {
      let existingGallery: string[] = [];
      const [existingGalleryRow] = (await this.sequelize.query(
        `SELECT value FROM share_site_settings WHERE key = 'gallery_images' LIMIT 1`,
        { type: 'SELECT' as any },
      )) as any[];
      if (existingGalleryRow?.value) {
        try {
          const p = JSON.parse(String(existingGalleryRow.value));
          if (Array.isArray(p)) existingGallery = p.map((x) => String(x || ''));
        } catch {}
      }

      const resolvedGallery = dto.galleryImages
        .slice(0, 12)
        .map((item) => {
          const s = String(item || '').trim();
          const m = s.match(/\/gallery-image\/(\d+)/);
          if (m && existingGallery[Number(m[1])]) {
            return existingGallery[Number(m[1])];
          }
          return s;
        })
        .filter(Boolean);

      if (resolvedGallery.length === 0) {
        await this.sequelize.query(`DELETE FROM share_site_settings WHERE key = 'gallery_images'`);
      } else {
        await this.sequelize.query(
          `INSERT INTO share_site_settings (key, value, updated_at)
           VALUES ('gallery_images', :val, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          { replacements: { val: JSON.stringify(resolvedGallery) } },
        );
      }
    }

    if (Array.isArray(dto.heroSliderImages)) {
      let existingSlides: string[] = [];
      const [existingRow] = (await this.sequelize.query(
        `SELECT value FROM share_site_settings WHERE key = 'hero_slider_images' LIMIT 1`,
        { type: 'SELECT' as any },
      )) as any[];
      if (existingRow?.value) {
        try {
          const p = JSON.parse(String(existingRow.value));
          if (Array.isArray(p)) existingSlides = p.map((x) => String(x || ''));
        } catch {}
      }

      const resolvedSlides = dto.heroSliderImages
        .slice(0, 5)
        .map((item) => {
          const s = String(item || '').trim();
          const m = s.match(/\/hero-slide\/(\d+)/);
          if (m && existingSlides[Number(m[1])]) {
            return existingSlides[Number(m[1])];
          }
          return s;
        })
        .filter(Boolean);

      if (resolvedSlides.length === 0) {
        await this.sequelize.query(`DELETE FROM share_site_settings WHERE key = 'hero_slider_images'`);
      } else {
        await this.sequelize.query(
          `INSERT INTO share_site_settings (key, value, updated_at)
           VALUES ('hero_slider_images', :val, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          { replacements: { val: JSON.stringify(resolvedSlides) } },
        );
      }
    }

    if (Array.isArray(dto.experienceStats)) {
      const cleanedStats = dto.experienceStats
        .slice(0, 4)
        .map((item: any) => ({
          valueBn: String(item?.valueBn || '').trim(),
          valueEn: String(item?.valueEn || '').trim(),
          labelBn: String(item?.labelBn || '').trim(),
          labelEn: String(item?.labelEn || '').trim(),
        }))
        .filter((s) => s.valueBn || s.valueEn || s.labelBn || s.labelEn);
      if (cleanedStats.length === 0) {
        await this.sequelize.query(`DELETE FROM share_site_settings WHERE key = 'experience_stats'`);
      } else {
        await this.sequelize.query(
          `INSERT INTO share_site_settings (key, value, updated_at)
           VALUES ('experience_stats', :val, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          { replacements: { val: JSON.stringify(cleanedStats) } },
        );
      }
    }

    if (Array.isArray(dto.testimonials)) {
      const cleanedTestimonials = dto.testimonials
        .slice(0, 6)
        .map((item: any) => ({
          nameBn: String(item?.nameBn || '').trim(),
          nameEn: String(item?.nameEn || '').trim(),
          roleBn: String(item?.roleBn || '').trim(),
          roleEn: String(item?.roleEn || '').trim(),
          quoteBn: String(item?.quoteBn || '').trim(),
          quoteEn: String(item?.quoteEn || '').trim(),
          rating:
            typeof item?.rating === 'number' && Number.isFinite(item.rating)
              ? Math.min(5, Math.max(1, Math.round(item.rating)))
              : 5,
          avatarGradient: String(item?.avatarGradient || '').trim(),
        }))
        .filter((s) => s.nameBn || s.nameEn || s.roleBn || s.roleEn || s.quoteBn || s.quoteEn);
      if (cleanedTestimonials.length === 0) {
        await this.sequelize.query(`DELETE FROM share_site_settings WHERE key = 'testimonials'`);
      } else {
        await this.sequelize.query(
          `INSERT INTO share_site_settings (key, value, updated_at)
           VALUES ('testimonials', :val, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          { replacements: { val: JSON.stringify(cleanedTestimonials) } },
        );
      }
    }

    if (Array.isArray(dto.landingHeroImages)) {
      let existingSlides: string[] = [];
      const [existingRow] = (await this.sequelize.query(
        `SELECT value FROM share_site_settings WHERE key = 'landing_hero_images' LIMIT 1`,
        { type: 'SELECT' as any },
      )) as any[];
      if (existingRow?.value) {
        try {
          const p = JSON.parse(String(existingRow.value));
          if (Array.isArray(p)) existingSlides = p.map((x) => String(x || ''));
        } catch {}
      }

      const resolvedSlides = dto.landingHeroImages
        .slice(0, 5)
        .map((item) => {
          const s = String(item || '').trim();
          const m = s.match(/\/landing-hero-slide\/(\d+)/);
          if (m && existingSlides[Number(m[1])]) {
            return existingSlides[Number(m[1])];
          }
          return s;
        })
        .filter(Boolean);

      if (resolvedSlides.length === 0) {
        await this.sequelize.query(`DELETE FROM share_site_settings WHERE key = 'landing_hero_images'`);
      } else {
        await this.sequelize.query(
          `INSERT INTO share_site_settings (key, value, updated_at)
           VALUES ('landing_hero_images', :val, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          { replacements: { val: JSON.stringify(resolvedSlides) } },
        );
      }
    }

    if (dto.landingHeroText && typeof dto.landingHeroText === 'object' && !Array.isArray(dto.landingHeroText)) {
      const sanitizedText = {
        titleLine1Bn: String(dto.landingHeroText.titleLine1Bn || '').trim(),
        titleLine1En: String(dto.landingHeroText.titleLine1En || '').trim(),
        highlightBn: String(dto.landingHeroText.highlightBn || '').trim(),
        highlightEn: String(dto.landingHeroText.highlightEn || '').trim(),
        titleLine2Bn: String(dto.landingHeroText.titleLine2Bn || '').trim(),
        titleLine2En: String(dto.landingHeroText.titleLine2En || '').trim(),
      };
      const hasAny = Object.values(sanitizedText).some(Boolean);
      if (!hasAny) {
        await this.sequelize.query(`DELETE FROM share_site_settings WHERE key = 'landing_hero_text'`);
      } else {
        await this.sequelize.query(
          `INSERT INTO share_site_settings (key, value, updated_at)
           VALUES ('landing_hero_text', :val, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          { replacements: { val: JSON.stringify(sanitizedText) } },
        );
      }
    }

    const entries: Array<[string, string | undefined]> = [
      ['hero_image_url', dto.heroImageUrl],
      ['site_logo_url', dto.siteLogoUrl],
      ['contact_phone', dto.contactPhone],
      ['contact_email', dto.contactEmail],
      ['contact_address', dto.contactAddress],
      ['contact_address_en', dto.contactAddressEn],
      ['projects_banner_image_url', dto.projectsBannerImageUrl],
      ['intro_video', dto.introVideo],
      ['trusted_developer_image', dto.trustedDeveloperImage],
      ['invest_intro_image', dto.investIntroImage],
      ['inquiry_image', dto.inquiryImage],
    ];
    for (const [key, raw] of entries) {
      if (raw === undefined) continue;
      const val = raw.trim();
      if (!val) {
        await this.sequelize.query(`DELETE FROM share_site_settings WHERE key = :key`, {
          replacements: { key },
        });
      } else {
        await this.sequelize.query(
          `INSERT INTO share_site_settings (key, value, updated_at)
           VALUES (:key, :val, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          { replacements: { key, val } },
        );
      }
    }
    this.siteSettingsCache = null;
    return this.getPublicSiteSettings();
  }

  async markNotificationRead(userId: number, id: number) {
    await this.sequelize.query(
      `UPDATE share_user_notifications SET is_read = true, updated_at = NOW() WHERE id = :id AND user_id = :userId`,
      { replacements: { id, userId } },
    );
    return { success: true };
  }

  async markAllNotificationsRead(userId: number) {
    await this.sequelize.query(
      `UPDATE share_user_notifications SET is_read = true, updated_at = NOW() WHERE user_id = :userId AND is_read = false`,
      { replacements: { userId } },
    );
    return { success: true };
  }

  /* ==================== PACKAGES & SUBSCRIPTIONS ==================== */

  private mapPackageRow(r: any) {
    const rawGuide = r.bkash_guide_image_url || r.bkashGuideImageUrl || '';
    const bkashGuideImageUrl =
      typeof rawGuide === 'string' && rawGuide.startsWith('data:image')
        ? `/realbizpro/api/v1/share-project/public/packages/${r.uuid}/bkash-guide`
        : rawGuide;
    const rawExtra = r.extra_features ?? r.extraFeatures;
    const extraFeatures = this.normalizeExtraFeatures(rawExtra);
    return {
      id: Number(r.id),
      uuid: r.uuid,
      name: r.name,
      durationDays: Number(r.duration_days ?? r.durationDays ?? 30),
      price: Number(r.price ?? 0),
      canFavorite: Boolean(r.can_favorite ?? r.canFavorite ?? true),
      canCompare: Boolean(r.can_compare ?? r.canCompare ?? true),
      canViewViewers: Boolean(r.can_view_viewers ?? r.canViewViewers ?? false),
      canViewComparers: Boolean(r.can_view_comparers ?? r.canViewComparers ?? false),
      extraFeatures,
      paymentMethod: String(r.payment_method ?? r.paymentMethod ?? 'free_trial'),
      bkashGuideImageUrl,
      description: r.description || '',
      isActive: Boolean(r.is_active ?? r.isActive ?? true),
      createdAt: r.created_at || r.createdAt,
    };
  }

  async getPublicPackages() {
    const rows = (await this.sequelize.query(
      `SELECT id, uuid, name, duration_days, price, can_favorite, can_compare, can_view_viewers, can_view_comparers,
              extra_features, payment_method,
              CASE WHEN bkash_guide_image_url LIKE 'data:image%' THEN '/realbizpro/api/v1/share-project/public/packages/' || uuid || '/bkash-guide' ELSE COALESCE(bkash_guide_image_url, '') END AS bkash_guide_image_url,
              description, is_active, created_at
       FROM share_packages
       WHERE is_active = true
       ORDER BY duration_days ASC, price ASC, id ASC`,
      { type: 'SELECT' as any },
    )) as any[];
    return (rows || []).map((r) => this.mapPackageRow(r));
  }

  async getPackageBkashGuideBuffer(uuid: string) {
    const [row] = (await this.sequelize.query(
      `SELECT bkash_guide_image_url FROM share_packages WHERE uuid = :uuid LIMIT 1`,
      { replacements: { uuid }, type: 'SELECT' as any },
    )) as any[];
    const raw = row?.bkash_guide_image_url as string | undefined;
    if (!raw) return { buffer: null, contentType: null, redirectUrl: null };
    if (raw.startsWith('data:image')) {
      const match = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!match) return { buffer: null, contentType: null, redirectUrl: null };
      return { buffer: Buffer.from(match[2], 'base64'), contentType: match[1], redirectUrl: null };
    }
    return { buffer: null, contentType: null, redirectUrl: raw };
  }

  async getAdminPackages() {
    const rows = (await this.sequelize.query(
      `SELECT id, uuid, name, duration_days, price, can_favorite, can_compare, can_view_viewers, can_view_comparers,
              extra_features, payment_method,
              CASE WHEN bkash_guide_image_url LIKE 'data:image%' THEN '/realbizpro/api/v1/share-project/public/packages/' || uuid || '/bkash-guide' ELSE COALESCE(bkash_guide_image_url, '') END AS bkash_guide_image_url,
              description, is_active, created_at
       FROM share_packages
       ORDER BY id DESC`,
      { type: 'SELECT' as any },
    )) as any[];
    return (rows || []).map((r) => this.mapPackageRow(r));
  }

  private normalizeExtraFeatures(raw: any): Array<string | { bn: string; en: string }> {
    if (!Array.isArray(raw)) return [];
    const out: Array<string | { bn: string; en: string }> = [];
    for (const item of raw) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const bn = String(item.bn || '').trim();
        const en = String(item.en || '').trim();
        if (bn || en) out.push({ bn: bn || en, en: en || bn });
      } else {
        const s = String(item || '').trim();
        if (s && s !== '[object Object]') out.push(s);
      }
    }
    return out;
  }

  async createAdminPackage(body: any) {
    if (!body?.name?.trim()) throw new BadRequestException('Package name is required');
    const extraFeatures = this.normalizeExtraFeatures(body.extraFeatures);
    const [created] = (await this.sequelize.query(
      `INSERT INTO share_packages
       (name, duration_days, price, can_favorite, can_compare, can_view_viewers, can_view_comparers, extra_features, payment_method, bkash_guide_image_url, description, is_active)
       VALUES (:name, :durationDays, :price, :canFavorite, :canCompare, :canViewViewers, :canViewComparers, :extraFeatures::jsonb, :paymentMethod, :bkashGuideImageUrl, :description, :isActive)
       RETURNING *`,
      {
        replacements: {
          name: body.name.trim(),
          durationDays: Number(body.durationDays || 30),
          price: Number(body.price || 0),
          canFavorite: body.canFavorite !== undefined ? Boolean(body.canFavorite) : true,
          canCompare: body.canCompare !== undefined ? Boolean(body.canCompare) : true,
          canViewViewers: Boolean(body.canViewViewers),
          canViewComparers: Boolean(body.canViewComparers),
          extraFeatures: JSON.stringify(extraFeatures),
          paymentMethod: ['manual_bkash', 'gateway', 'free_trial'].includes(body.paymentMethod)
            ? body.paymentMethod
            : 'free_trial',
          bkashGuideImageUrl: body.bkashGuideImageUrl || null,
          description: body.description || '',
          isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
        },
        type: 'SELECT' as any,
      },
    )) as any[];
    return this.mapPackageRow(created);
  }

  async updateAdminPackage(uuid: string, body: any) {
    const [existing] = (await this.sequelize.query(
      `SELECT * FROM share_packages WHERE uuid = :uuid LIMIT 1`,
      { replacements: { uuid }, type: 'SELECT' as any },
    )) as any[];
    if (!existing) throw new NotFoundException('Package not found');
    const nextExtra = Array.isArray(body.extraFeatures)
      ? this.normalizeExtraFeatures(body.extraFeatures)
      : Array.isArray(existing.extra_features)
        ? this.normalizeExtraFeatures(existing.extra_features)
        : [];
    const [updated] = (await this.sequelize.query(
      `UPDATE share_packages SET
        name = :name,
        duration_days = :durationDays,
        price = :price,
        can_favorite = :canFavorite,
        can_compare = :canCompare,
        can_view_viewers = :canViewViewers,
        can_view_comparers = :canViewComparers,
        extra_features = :extraFeatures::jsonb,
        payment_method = :paymentMethod,
        bkash_guide_image_url = :bkashGuideImageUrl,
        description = :description,
        is_active = :isActive,
        updated_at = NOW()
       WHERE uuid = :uuid
       RETURNING *`,
      {
        replacements: {
          uuid,
          name: body.name !== undefined ? String(body.name).trim() : existing.name,
          durationDays: body.durationDays !== undefined ? Number(body.durationDays) : Number(existing.duration_days),
          price: body.price !== undefined ? Number(body.price) : Number(existing.price),
          canFavorite: body.canFavorite !== undefined ? Boolean(body.canFavorite) : Boolean(existing.can_favorite),
          canCompare: body.canCompare !== undefined ? Boolean(body.canCompare) : Boolean(existing.can_compare),
          canViewViewers: body.canViewViewers !== undefined ? Boolean(body.canViewViewers) : Boolean(existing.can_view_viewers),
          canViewComparers: body.canViewComparers !== undefined ? Boolean(body.canViewComparers) : Boolean(existing.can_view_comparers),
          extraFeatures: JSON.stringify(nextExtra),
          paymentMethod: ['manual_bkash', 'gateway', 'free_trial'].includes(body.paymentMethod)
            ? body.paymentMethod
            : existing.payment_method,
          bkashGuideImageUrl:
            body.bkashGuideImageUrl !== undefined && !String(body.bkashGuideImageUrl).includes('/bkash-guide')
              ? body.bkashGuideImageUrl || null
              : existing.bkash_guide_image_url,
          description: body.description !== undefined ? String(body.description) : existing.description,
          isActive: body.isActive !== undefined ? Boolean(body.isActive) : Boolean(existing.is_active),
        },
        type: 'SELECT' as any,
      },
    )) as any[];
    return this.mapPackageRow(updated);
  }

  async deleteAdminPackage(uuid: string) {
    await this.sequelize.query(`DELETE FROM share_packages WHERE uuid = :uuid`, { replacements: { uuid } });
    return { message: 'Package deleted successfully' };
  }

  async getUserActivePackage(userId: number, email?: string) {
    const cleanEmail = email?.trim().toLowerCase() || null;
    const [row] = (await this.sequelize.query(
      `SELECT s.*, p.can_favorite, p.can_compare, p.can_view_viewers, p.can_view_comparers
       FROM share_package_subscriptions s
       JOIN share_packages p ON p.id = s.package_id
       WHERE s.status = 'active'
         AND s.expires_at > NOW()
         AND (s.user_id = :userId ${cleanEmail ? 'OR LOWER(s.buyer_email) = :cleanEmail' : ''})
       ORDER BY s.expires_at DESC
       LIMIT 1`,
      { replacements: { userId, ...(cleanEmail ? { cleanEmail } : {}) }, type: 'SELECT' as any },
    )) as any[];
    if (!row) return null;
    return {
      uuid: row.uuid,
      packageId: Number(row.package_id),
      packageName: row.package_name,
      durationDays: Number(row.duration_days),
      price: Number(row.price),
      canFavorite: Boolean(row.can_favorite),
      canCompare: Boolean(row.can_compare),
      canViewViewers: Boolean(row.can_view_viewers),
      canViewComparers: Boolean(row.can_view_comparers),
      startsAt: row.starts_at,
      expiresAt: row.expires_at,
      status: row.status,
    };
  }

  private async activateSubscriptionAndAutoRegisterBuyer(sub: any) {
    const durationDays = Math.max(1, Number(sub.duration_days || 30));
    let linkedUserId = sub.user_id ? Number(sub.user_id) : null;
    const cleanEmail = String(sub.buyer_email || '').trim().toLowerCase();
    const cleanPhone = String(sub.buyer_phone || '').trim();
    const cleanName = String(sub.buyer_name || 'Buyer').trim();
    let autoCreated = false;

    if (!linkedUserId && cleanEmail) {
      const existingBuyer = await this.shareUserModel.findOne({
        where: {
          userType: 'buyer',
          [Op.or]: [
            Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('email')), cleanEmail),
            ...(cleanPhone ? [{ phone: cleanPhone }] : []),
          ],
        },
        attributes: ['id', 'email', 'allowLeadView'],
      });

      if (existingBuyer) {
        linkedUserId = Number(existingBuyer.id);
        await existingBuyer.update({ allowLeadView: true } as any);
      } else {
        const plainPassword = `Mk${Math.random().toString(36).slice(2, 8)}${Math.floor(10 + Math.random() * 89)}`;
        const passwordHash = await argon2.hash(plainPassword, { timeCost: 2, memoryCost: 16384 });
        const createdUser = await this.shareUserModel.create({
          name: cleanName,
          email: cleanEmail,
          phone: cleanPhone || null,
          passwordHash,
          role: ShareUserRole.OWNER,
          userType: 'buyer',
          status: ShareUserStatus.ACTIVE,
          emailVerified: true,
          allowLeadView: true,
          profile: {
            role: 'buyer',
            presentAddress: sub.buyer_address || '',
          },
        } as any);
        linkedUserId = Number(createdUser.id);
        autoCreated = true;

        const frontendBase = (this.configService?.get<string>('FRONTEND_URL') || 'http://localhost:3000').replace(/\/+$/, '');
        const loginUrl = `${frontendBase}/login`;
        if (this.mailerService) {
          try {
            await this.mailerService.sendMail({
              to: cleanEmail,
              subject: `মালিকানা (Malikana) - ${sub.package_name} প্যাকেজ অ্যাক্টিভ হয়েছে ও বায়ার একাউন্ট তৈরি হয়েছে`,
              html: `
                <div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:16px">
                  <h2 style="color:#059669;margin-top:0">অভিনন্দন ${cleanName}!</h2>
                  <p>আপনার <strong>${sub.package_name}</strong> (${durationDays} দিন) প্যাকেজটি সফলভাবে চালু হয়েছে এবং আপনার বায়ার (Buyer) অ্যাকাউন্ট তৈরি করা হয়েছে।</p>
                  <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin:16px 0">
                    <p style="margin:4px 0"><strong>Login URL:</strong> <a href="${loginUrl}">${loginUrl}</a></p>
                    <p style="margin:4px 0"><strong>Username / Email:</strong> ${cleanEmail}</p>
                    <p style="margin:4px 0"><strong>Password:</strong> <code style="background:#ecfdf5;color:#047857;padding:2px 6px;border-radius:6px">${plainPassword}</code></p>
                  </div>
                  <p style="color:#64748b;font-size:12px">লগইন করার পর প্রোফাইল থেকে পাসওয়ার্ড পরিবর্তন করে নিতে পারবেন।</p>
                </div>
              `,
            });
          } catch (err) {
            console.warn('Package welcome email failed (SMTP fallback):', (err as any)?.message || err);
          }
        }
      }
    } else if (linkedUserId) {
      await this.shareUserModel.update({ allowLeadView: true } as any, { where: { id: linkedUserId } });
    }

    const [updatedSub] = (await this.sequelize.query(
      `UPDATE share_package_subscriptions
       SET status = 'active',
           user_id = COALESCE(:linkedUserId, user_id),
           starts_at = NOW(),
           expires_at = NOW() + (:durationDays || ' days')::interval,
           updated_at = NOW()
       WHERE uuid = :uuid
       RETURNING *`,
      {
        replacements: { uuid: sub.uuid, linkedUserId, durationDays },
        type: 'SELECT' as any,
      },
    )) as any[];

    return { subscription: updatedSub, autoCreatedBuyer: autoCreated };
  }

  async purchasePackage(
    packageUuid: string,
    body: {
      buyerName: string;
      buyerPhone: string;
      buyerEmail: string;
      buyerAddress?: string;
      transactionNumber?: string;
      userId?: number;
    },
  ) {
    if (!body?.buyerName?.trim() || !body?.buyerPhone?.trim() || !body?.buyerEmail?.trim()) {
      throw new BadRequestException('Name, Phone, and Email are required');
    }
    const [pkg] = (await this.sequelize.query(
      `SELECT * FROM share_packages WHERE uuid = :packageUuid AND is_active = true LIMIT 1`,
      { replacements: { packageUuid }, type: 'SELECT' as any },
    )) as any[];
    if (!pkg) throw new NotFoundException('Package not found');

    const method = String(pkg.payment_method || 'free_trial');
    if (method === 'manual_bkash' && !body.transactionNumber?.trim()) {
      throw new BadRequestException('বিকাশ ট্রানজেকশন নম্বর (Transaction Number) দিতে হবে।');
    }

    const [sub] = (await this.sequelize.query(
      `INSERT INTO share_package_subscriptions
       (package_id, package_name, duration_days, price, payment_method, transaction_number, buyer_name, buyer_phone, buyer_email, buyer_address, user_id, status)
       VALUES (:packageId, :packageName, :durationDays, :price, :paymentMethod, :transactionNumber, :buyerName, :buyerPhone, :buyerEmail, :buyerAddress, :userId, 'pending')
       RETURNING *`,
      {
        replacements: {
          packageId: pkg.id,
          packageName: pkg.name,
          durationDays: Number(pkg.duration_days),
          price: Number(pkg.price),
          paymentMethod: method,
          transactionNumber: body.transactionNumber?.trim() || null,
          buyerName: body.buyerName.trim(),
          buyerPhone: body.buyerPhone.trim(),
          buyerEmail: body.buyerEmail.trim().toLowerCase(),
          buyerAddress: body.buyerAddress?.trim() || null,
          userId: body.userId ? Number(body.userId) : null,
        },
        type: 'SELECT' as any,
      },
    )) as any[];

    if (method === 'free_trial') {
      const activated = await this.activateSubscriptionAndAutoRegisterBuyer(sub);
      return {
        status: 'active',
        message: 'ফ্রি ট্রায়াল প্যাকেজ সফলভাবে চালু হয়েছে!',
        subscription: activated.subscription,
        autoCreatedBuyer: activated.autoCreatedBuyer,
      };
    }

    if (method === 'gateway' && this.sslcommerzService) {
      const port = this.configService?.get<string>('PORT') || '5002';
      const rawDomain = (this.configService?.get<string>('BACKEND_DOMAIN') || `http://localhost:${port}`).replace(/\/+$/, '');
      const apiBase =
        rawDomain === 'http://localhost' || rawDomain === 'http://127.0.0.1'
          ? `${rawDomain}:${port}`
          : rawDomain;
      const frontendBase = (this.configService?.get<string>('FRONTEND_URL') || 'http://localhost:3000').replace(/\/+$/, '');
      const tranId = `PKG-${sub.id}-${Date.now()}`;
      await this.sequelize.query(
        `UPDATE share_package_subscriptions SET transaction_number = :tranId, updated_at = NOW() WHERE uuid = :uuid`,
        { replacements: { tranId, uuid: sub.uuid } },
      );
      const res = await this.sslcommerzService.initiatePaymentSession({
        totalAmount: Math.max(10, Number(pkg.price || 10)),
        tranId,
        successUrl: `${apiBase}/realbizpro/api/v1/share-project/public/packages/gateway-success?subUuid=${sub.uuid}`,
        failUrl: `${apiBase}/realbizpro/api/v1/share-project/public/packages/gateway-fail?subUuid=${sub.uuid}&reason=failed`,
        cancelUrl: `${apiBase}/realbizpro/api/v1/share-project/public/packages/gateway-fail?subUuid=${sub.uuid}&reason=cancelled`,
        ipnUrl: `${apiBase}/realbizpro/api/v1/share-project/public/packages/gateway-success?subUuid=${sub.uuid}`,
        customerName: body.buyerName.trim(),
        customerEmail: body.buyerEmail.trim(),
        customerPhone: body.buyerPhone.trim(),
        customerAddress: body.buyerAddress?.trim() || 'Dhaka',
        productName: pkg.name,
      });
      if (res.gatewayUrl) {
        return {
          status: 'redirect',
          paymentUrl: res.gatewayUrl,
          subscription: { ...sub, transaction_number: tranId },
        };
      }
      throw new BadRequestException(res.failedreason || 'Could not initiate payment gateway');
    }

    return {
      status: 'pending',
      message: 'আপনার বিকাশ পেমেন্ট তথ্য জমা হয়েছে। এডমিন কনফার্ম করলেই প্যাকেজটি চালু হবে।',
      subscription: sub,
    };
  }

  async handleGatewayPackageSuccess(subUuid: string, callbackData?: Record<string, any>) {
    const frontendBase = (this.configService?.get<string>('FRONTEND_URL') || 'http://localhost:3000').replace(/\/+$/, '');
    if (!subUuid) return `${frontendBase}/?package=failed#packages`;
    const [sub] = (await this.sequelize.query(
      `SELECT * FROM share_package_subscriptions WHERE uuid = :subUuid LIMIT 1`,
      { replacements: { subUuid }, type: 'SELECT' as any },
    )) as any[];
    if (!sub) return `${frontendBase}/?package=failed#packages`;

    const valId = callbackData?.val_id ? String(callbackData.val_id) : '';
    if (valId && this.sslcommerzService) {
      try {
        const validation = await this.sslcommerzService.validateTransaction(valId);
        if (!['VALID', 'VALIDATED'].includes(String(validation?.status || '').toUpperCase())) {
          await this.sequelize.query(
            `UPDATE share_package_subscriptions SET status = 'failed', updated_at = NOW() WHERE uuid = :subUuid`,
            { replacements: { subUuid } },
          );
          return `${frontendBase}/?package=failed#packages`;
        }
        const verifiedTxn = validation.bank_tran_id || validation.tran_id || valId;
        await this.sequelize.query(
          `UPDATE share_package_subscriptions SET transaction_number = :verifiedTxn, updated_at = NOW() WHERE uuid = :subUuid`,
          { replacements: { verifiedTxn, subUuid } },
        );
      } catch (err) {
        console.warn('SSLCommerz validation error:', (err as any)?.message || err);
        return `${frontendBase}/?package=failed#packages`;
      }
    }

    if (sub.status !== 'active') {
      await this.activateSubscriptionAndAutoRegisterBuyer(sub);
    }
    return `${frontendBase}/?package=success&pkg=${encodeURIComponent(sub.package_name || '')}#packages`;
  }

  async handleGatewayPackageAbort(subUuid: string, reason: 'failed' | 'cancelled') {
    const frontendBase = (this.configService?.get<string>('FRONTEND_URL') || 'http://localhost:3000').replace(/\/+$/, '');
    if (subUuid) {
      await this.sequelize.query(
        `UPDATE share_package_subscriptions SET status = :reason, updated_at = NOW() WHERE uuid = :subUuid AND status = 'pending'`,
        { replacements: { reason, subUuid } },
      );
    }
    return `${frontendBase}/?package=${reason}#packages`;
  }

  async getAdminPackageSubscriptions() {
    const rows = (await this.sequelize.query(
      `SELECT * FROM share_package_subscriptions ORDER BY created_at DESC LIMIT 200`,
      { type: 'SELECT' as any },
    )) as any[];
    return rows || [];
  }

  async confirmAdminPackageSubscription(uuid: string) {
    const [sub] = (await this.sequelize.query(
      `SELECT * FROM share_package_subscriptions WHERE uuid = :uuid LIMIT 1`,
      { replacements: { uuid }, type: 'SELECT' as any },
    )) as any[];
    if (!sub) throw new NotFoundException('Subscription not found');
    const res = await this.activateSubscriptionAndAutoRegisterBuyer(sub);
    return {
      message: 'প্যাকেজ সফলভাবে কনফার্ম ও অ্যাক্টিভ করা হয়েছে।',
      ...res,
    };
  }

  /* ==================== BANGLADESH MOUZA MAPS (ADMIN + PUBLIC) ==================== */

  private mouzaTableReady = false;

  private async ensureMouzaTable() {
    if (this.mouzaTableReady) return;
    await this.sequelize.query(`
      CREATE TABLE IF NOT EXISTS share_project_mouza_maps (
        id SERIAL PRIMARY KEY,
        uuid UUID UNIQUE NOT NULL,
        title TEXT DEFAULT '',
        division VARCHAR(80) NOT NULL,
        district VARCHAR(100) NOT NULL,
        upazila VARCHAR(100) DEFAULT '',
        mouza_name VARCHAR(160) NOT NULL,
        jl_no VARCHAR(60) DEFAULT '',
        khatian_no VARCHAR(80) DEFAULT '',
        file_type VARCHAR(20) NOT NULL DEFAULT 'image',
        file_url TEXT NOT NULL,
        notes TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    this.mouzaTableReady = true;
  }

  private mapMouzaRow(row: any) {
    const rawUrl = String(row.file_url || '');
    const ts = row.updated_at ? Math.floor(new Date(row.updated_at).getTime() / 1000) : 1;
    const publicFileUrl = rawUrl.startsWith('data:')
      ? `/realbizpro/api/v1/share-project/public/mouza-maps/${row.uuid}/file?v=${ts}`
      : rawUrl;
    return {
      id: Number(row.id),
      uuid: String(row.uuid),
      title: String(row.title || ''),
      division: String(row.division || ''),
      district: String(row.district || ''),
      upazila: String(row.upazila || ''),
      mouzaName: String(row.mouza_name || ''),
      jlNo: String(row.jl_no || ''),
      khatianNo: String(row.khatian_no || ''),
      fileType: String(row.file_type || 'image') as 'image' | 'pdf',
      fileUrl: publicFileUrl,
      notes: String(row.notes || ''),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async listMouzaMaps(filters?: {
    division?: string;
    district?: string;
    upazila?: string;
    khatianNo?: string;
    fileType?: string;
    q?: string;
  }) {
    await this.ensureMouzaTable();
    const where: string[] = ['1=1'];
    const replacements: Record<string, any> = {};

    if (filters?.division && filters.division !== 'all') {
      where.push('LOWER(division) = LOWER(:division)');
      replacements.division = filters.division.trim();
    }
    if (filters?.district?.trim()) {
      where.push('LOWER(district) LIKE LOWER(:district)');
      replacements.district = `%${filters.district.trim()}%`;
    }
    if (filters?.upazila?.trim()) {
      where.push('LOWER(upazila) LIKE LOWER(:upazila)');
      replacements.upazila = `%${filters.upazila.trim()}%`;
    }
    if (filters?.khatianNo?.trim()) {
      where.push('LOWER(khatian_no) LIKE LOWER(:khatianNo)');
      replacements.khatianNo = `%${filters.khatianNo.trim()}%`;
    }
    if (filters?.fileType && ['image', 'pdf'].includes(filters.fileType.toLowerCase())) {
      where.push('LOWER(file_type) = LOWER(:fileType)');
      replacements.fileType = filters.fileType.trim();
    }
    if (filters?.q?.trim()) {
      where.push(
        '(LOWER(title) LIKE LOWER(:q) OR LOWER(division) LIKE LOWER(:q) OR LOWER(district) LIKE LOWER(:q) OR LOWER(upazila) LIKE LOWER(:q) OR LOWER(mouza_name) LIKE LOWER(:q) OR LOWER(jl_no) LIKE LOWER(:q) OR LOWER(khatian_no) LIKE LOWER(:q))',
      );
      replacements.q = `%${filters.q.trim()}%`;
    }

    const rows = (await this.sequelize.query(
      `SELECT id, uuid, title, division, district, upazila, mouza_name, jl_no, khatian_no, file_type, file_url, notes, created_at, updated_at
       FROM share_project_mouza_maps
       WHERE ${where.join(' AND ')}
       ORDER BY created_at DESC
       LIMIT 300`,
      { replacements, type: 'SELECT' as any },
    )) as any[];

    return (rows || []).map((r) => this.mapMouzaRow(r));
  }

  async getMouzaMapFileBuffer(uuid: string) {
    await this.ensureMouzaTable();
    const [row] = (await this.sequelize.query(
      `SELECT file_url, file_type FROM share_project_mouza_maps WHERE uuid = :uuid LIMIT 1`,
      { replacements: { uuid }, type: 'SELECT' as any },
    )) as any[];
    if (!row?.file_url) {
      throw new NotFoundException('Mouza map file not found');
    }
    const raw = String(row.file_url);
    if (raw.startsWith('data:')) {
      const match = raw.match(/^data:([^;]+);base64,(.+)$/);
      if (!match) throw new BadRequestException('Invalid stored file');
      return {
        buffer: Buffer.from(match[2], 'base64'),
        contentType: match[1],
        redirectUrl: null,
      };
    }
    return { buffer: null, contentType: null, redirectUrl: raw };
  }

  async createAdminMouzaMap(body: any) {
    await this.ensureMouzaTable();
    const division = String(body?.division || '').trim();
    const district = String(body?.district || '').trim();
    const mouzaName = String(body?.mouzaName || '').trim();
    const fileUrl = String(body?.fileUrl || '').trim();
    if (!division || !district || !mouzaName || !fileUrl) {
      throw new BadRequestException('Division, district, mouzaName and fileUrl are required');
    }
    const inferredType =
      body?.fileType === 'pdf' ||
      fileUrl.toLowerCase().includes('application/pdf') ||
      fileUrl.toLowerCase().endsWith('.pdf')
        ? 'pdf'
        : 'image';

    const uuid = crypto.randomUUID();
    await this.sequelize.query(
      `INSERT INTO share_project_mouza_maps (uuid, title, division, district, upazila, mouza_name, jl_no, khatian_no, file_type, file_url, notes)
       VALUES (:uuid, :title, :division, :district, :upazila, :mouzaName, :jlNo, :khatianNo, :fileType, :fileUrl, :notes)`,
      {
        replacements: {
          uuid,
          title: String(body?.title || '').trim(),
          division,
          district,
          upazila: String(body?.upazila || '').trim(),
          mouzaName,
          jlNo: String(body?.jlNo || '').trim(),
          khatianNo: String(body?.khatianNo || '').trim(),
          fileType: inferredType,
          fileUrl,
          notes: String(body?.notes || '').trim(),
        },
      },
    );
    const [created] = (await this.sequelize.query(
      `SELECT * FROM share_project_mouza_maps WHERE uuid = :uuid LIMIT 1`,
      { replacements: { uuid }, type: 'SELECT' as any },
    )) as any[];
    return this.mapMouzaRow(created);
  }

  async updateAdminMouzaMap(uuid: string, body: any) {
    await this.ensureMouzaTable();
    const [existing] = (await this.sequelize.query(
      `SELECT * FROM share_project_mouza_maps WHERE uuid = :uuid LIMIT 1`,
      { replacements: { uuid }, type: 'SELECT' as any },
    )) as any[];
    if (!existing) throw new NotFoundException('Mouza map not found');

    const nextFileUrl = body?.fileUrl !== undefined ? String(body.fileUrl || '').trim() : String(existing.file_url);
    const nextFileType =
      body?.fileType === 'pdf' || body?.fileType === 'image'
        ? body.fileType
        : nextFileUrl.toLowerCase().includes('application/pdf') || nextFileUrl.toLowerCase().endsWith('.pdf')
          ? 'pdf'
          : 'image';

    await this.sequelize.query(
      `UPDATE share_project_mouza_maps
       SET title = :title,
           division = :division,
           district = :district,
           upazila = :upazila,
           mouza_name = :mouzaName,
           jl_no = :jlNo,
           khatian_no = :khatianNo,
           file_type = :fileType,
           file_url = :fileUrl,
           notes = :notes,
           updated_at = NOW()
       WHERE uuid = :uuid`,
      {
        replacements: {
          uuid,
          title: body?.title !== undefined ? String(body.title).trim() : existing.title,
          division: body?.division !== undefined ? String(body.division).trim() : existing.division,
          district: body?.district !== undefined ? String(body.district).trim() : existing.district,
          upazila: body?.upazila !== undefined ? String(body.upazila).trim() : existing.upazila,
          mouzaName: body?.mouzaName !== undefined ? String(body.mouzaName).trim() : existing.mouza_name,
          jlNo: body?.jlNo !== undefined ? String(body.jlNo).trim() : existing.jl_no,
          khatianNo: body?.khatianNo !== undefined ? String(body.khatianNo).trim() : existing.khatian_no,
          fileType: nextFileType,
          fileUrl: nextFileUrl,
          notes: body?.notes !== undefined ? String(body.notes).trim() : existing.notes,
        },
      },
    );
    const [updated] = (await this.sequelize.query(
      `SELECT * FROM share_project_mouza_maps WHERE uuid = :uuid LIMIT 1`,
      { replacements: { uuid }, type: 'SELECT' as any },
    )) as any[];
    return this.mapMouzaRow(updated);
  }

  async deleteAdminMouzaMap(uuid: string) {
    await this.ensureMouzaTable();
    await this.sequelize.query(`DELETE FROM share_project_mouza_maps WHERE uuid = :uuid`, {
      replacements: { uuid },
    });
    return { deleted: true };
  }
}
