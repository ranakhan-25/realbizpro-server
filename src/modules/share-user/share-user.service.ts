import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/sequelize';
import { MailerService } from '@nestjs-modules/mailer';
import * as argon2 from 'argon2';
import * as bcrypt from 'bcrypt';
import { randomBytes, createHash } from 'crypto';
import { Op, Sequelize } from 'sequelize';
import { ShareUser, ShareUserRole, ShareUserStatus } from '../../database/models/share-user/share-user.model';
import { SysUser } from '../../database/models/system/sys_user.model';
import {
  ChangeShareUserPasswordDto,
  ForgotShareUserPasswordDto,
  LoginShareUserDto,
  RefreshShareUserTokenDto,
  RegisterShareUserDto,
  ResetShareUserPasswordDto,
  UpdateShareUserProfileDto,
  VerifyShareUserEmailDto,
  VerifyShareUserOtpDto,
} from './dto/share-user-auth.dto';

@Injectable()
export class ShareUserService {
  constructor(
    @InjectModel(ShareUser) private readonly userModel: typeof ShareUser,
    @InjectModel(SysUser) private readonly sysUserModel: typeof SysUser,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @Optional() private readonly mailerService?: MailerService,
  ) {}

  private normalizeUserType(raw?: string): 'buyer' | 'seller' {
    const val = String(raw || '').trim().toLowerCase();
    if (val === 'buyer' || val === 'investor') return 'buyer';
    return 'seller';
  }

  private get secret() {
    return this.configService.get<string>('SHARE_PROJECT_JWT_SECRET') || 'share-project-development-secret';
  }

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private async tokens(user: ShareUser) {
    const payload = { sub: user.id, uuid: user.uuid, email: user.email, role: user.role, authType: 'share-user' };
    const refreshToken = randomBytes(48).toString('hex');
    const [accessToken] = await Promise.all([
      this.jwtService.signAsync(payload, { secret: this.secret, expiresIn: '1h' }),
      this.userModel.update(
        { refreshTokenHash: this.hashToken(refreshToken), lastLoginAt: new Date() },
        { where: { id: user.id } },
      ),
    ]);
    return { accessToken, tokenType: 'Bearer', refreshToken, expiresIn: 3600, user: this.safeUser(user) };
  }

  private safeUser(user: ShareUser) {
    const role = user.email === 'owner@shareproject.com' ? ShareUserRole.OWNER : user.role;
    const rawLogo = user.orgLogoUrl || null;
    const rawCover = user.orgCoverUrl || null;
    const isSelfLogoProxy = typeof rawLogo === 'string' && /\/public\/organizations\/\d+\/logo/.test(rawLogo);
    const isSelfCoverProxy = typeof rawCover === 'string' && /\/public\/organizations\/\d+\/cover/.test(rawCover);
    const ver = user.updatedAt ? new Date(user.updatedAt).getTime() : Date.now();
    const orgLogoUrl =
      typeof rawLogo === 'string' && rawLogo.startsWith('data:image')
        ? `/realbizpro/api/v1/share-project/public/organizations/${user.id}/logo?v=${ver}`
        : isSelfLogoProxy
          ? null
          : rawLogo;
    const orgCoverUrl =
      typeof rawCover === 'string' && rawCover.startsWith('data:image')
        ? `/realbizpro/api/v1/share-project/public/organizations/${user.id}/cover?v=${ver}`
        : isSelfCoverProxy
          ? null
          : rawCover;
    return {
      id: user.id,
      uuid: user.uuid,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role,
      userType: (user as any).userType || 'seller',
      profile: (user as any).profile || {},
      status: user.status,
      emailVerified: user.emailVerified,
      allowLeadView: Boolean(user.allowLeadView),
      orgLogoUrl,
      orgCoverUrl,
      createdAt: user.createdAt,
    };
  }

  async register(dto: RegisterShareUserDto) {
    const normalizedType = this.normalizeUserType(dto.userType);
    const cleanEmail = dto.email.trim().toLowerCase();
    const cleanPhone = dto.phone?.trim() || undefined;
    const existing = await this.userModel.findOne({
      where: {
        userType: normalizedType,
        [Op.or]: [
          Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('email')), cleanEmail),
          ...(cleanPhone ? [{ phone: cleanPhone }] : []),
        ],
      },
      attributes: ['id'],
    });
    if (existing) {
      throw new ConflictException(
        `A ${normalizedType === 'buyer' ? 'Buyer' : 'Seller'} account with this email or phone already exists`,
      );
    }
    const passwordHash = await argon2.hash(dto.password, { timeCost: 2, memoryCost: 16384 });
    const verificationToken = randomBytes(32).toString('hex');
    const user = await this.userModel.create({
      name: dto.name,
      email: cleanEmail,
      phone: cleanPhone,
      passwordHash,
      role: ShareUserRole.OWNER,
      userType: normalizedType,
      profile: dto.profile || {},
      status: ShareUserStatus.PENDING,
      emailVerified: false,
      emailVerificationTokenHash: this.hashToken(verificationToken),
    } as any);
    return { message: 'Registration successful. Verify your email.', verificationToken: process.env.NODE_ENV === 'production' ? undefined : verificationToken, user: this.safeUser(user) };
  }

  async login(dto: LoginShareUserDto) {
    const identifier = (dto.email || '').trim();
    const requestedType = dto.userType ? this.normalizeUserType(dto.userType) : null;
    const where: any = identifier.includes('@')
      ? Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('email')), identifier.toLowerCase())
      : {
          [Op.or]: [
            Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('email')), identifier.toLowerCase()),
            { name: identifier },
            ...(identifier ? [{ phone: identifier }] : []),
          ],
        };
    const candidates = await this.userModel.findAll({
      where,
      attributes: [
        'id',
        'uuid',
        'name',
        'email',
        'phone',
        'passwordHash',
        'role',
        'userType',
        'profile',
        'status',
        'emailVerified',
        'allowLeadView',
        [
          Sequelize.literal(
            `CASE WHEN org_logo_url LIKE 'data:image%' THEN 'data:image' ELSE org_logo_url END`,
          ),
          'orgLogoUrl',
        ],
        [
          Sequelize.literal(
            `CASE WHEN org_cover_url LIKE 'data:image%' THEN 'data:image' ELSE org_cover_url END`,
          ),
          'orgCoverUrl',
        ],
        'createdAt',
        'updatedAt',
      ],
    });
    const ordered = requestedType
      ? [
          ...candidates.filter((u) => this.normalizeUserType((u as any).userType) === requestedType),
          ...candidates.filter((u) => this.normalizeUserType((u as any).userType) !== requestedType),
        ]
      : candidates;
    let user: ShareUser | null = null;
    for (const candidate of ordered) {
      if (candidate.status === ShareUserStatus.BLOCKED) continue;
      if (await argon2.verify(candidate.passwordHash, dto.password)) {
        if (
          requestedType &&
          ordered.some((c) => this.normalizeUserType((c as any).userType) === requestedType) &&
          this.normalizeUserType((candidate as any).userType) !== requestedType &&
          candidate.role !== ShareUserRole.SUPER_ADMIN
        ) {
          continue;
        }
        user = candidate;
        break;
      }
    }
    if (!user) throw new UnauthorizedException('Invalid credentials');
    if (user.email === 'owner@shareproject.com' && user.role !== ShareUserRole.OWNER) {
      await this.userModel.update({ role: ShareUserRole.OWNER }, { where: { id: user.id } });
      user.role = ShareUserRole.OWNER;
    }
    return this.tokens(user);
  }

  async logout(userId: number) {
    const user = await this.userModel.findByPk(userId);
    if (!user) throw new NotFoundException('Share User not found');
    await user.update({ refreshTokenHash: null });
    return { message: 'Logged out successfully' };
  }

  async forgotPassword(dto: ForgotShareUserPasswordDto) {
    const cleanEmail = dto.email.trim().toLowerCase();
    const normalizedType = this.normalizeUserType(dto.userType);
    const user = await this.userModel.findOne({
      where: {
        userType: normalizedType,
        [Op.and]: [Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('email')), cleanEmail)],
      },
    });
    if (!user) {
      throw new NotFoundException(
        normalizedType === 'buyer'
          ? 'এই ইমেইলে কোনো বায়ার (Buyer) অ্যাকাউন্ট পাওয়া যায়নি।'
          : 'এই ইমেইলে কোনো সেলার (Seller) অ্যাকাউন্ট পাওয়া যায়নি।',
      );
    }
    const otp = String(Math.floor(1000 + Math.random() * 9000));
    const expiresAt = new Date(Date.now() + 3 * 60 * 1000);
    await user.update({
      passwordResetTokenHash: this.hashToken(`${normalizedType}:${cleanEmail}:${otp}`),
      passwordResetExpiresAt: expiresAt,
    });

    if (this.mailerService) {
      try {
        await this.mailerService.sendMail({
          to: user.email,
          subject: 'মালিকানা (Malikana) - Password Reset OTP',
          html: `
            <div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:16px">
              <h2 style="color:#0f172a;margin-top:0">Password Reset OTP (${normalizedType === 'buyer' ? 'Buyer' : 'Seller'} Account)</h2>
              <p style="color:#475569">আপনার পাসওয়ার্ড রিসেট করার ৪-ডিজিটের OTP কোড:</p>
              <div style="font-size:32px;font-weight:800;letter-spacing:10px;color:#059669;background:#ecfdf5;padding:16px 24px;border-radius:12px;text-align:center;margin:16px 0">${otp}</div>
              <p style="color:#dc2626;font-weight:600">গুরুত্বপূর্ণ: এই OTP কোডটি ৩ মিনিট পর এক্সপায়ার হয়ে যাবে (Expires in 3 minutes)।</p>
              <p style="color:#64748b;font-size:12px">আপনি যদি এই অনুরোধ না করে থাকেন, তাহলে ইমেইলটি উপেক্ষা করুন।</p>
            </div>
          `,
        });
      } catch (err) {
        console.warn('Could not send OTP email (SMTP fallback):', (err as any)?.message || err);
      }
    }

    return {
      message: 'আপনার ইমেইলে ৪ ডিজিটের OTP পাঠানো হয়েছে। কোডটি ৩ মিনিটের মধ্যে ব্যবহার করুন।',
      expiresInSeconds: 180,
      ...(process.env.NODE_ENV !== 'production' ? { devOtp: otp } : {}),
    };
  }

  async verifyOtp(dto: VerifyShareUserOtpDto) {
    const cleanEmail = dto.email.trim().toLowerCase();
    const normalizedType = this.normalizeUserType(dto.userType);
    const hash = this.hashToken(`${normalizedType}:${cleanEmail}:${dto.otp.trim()}`);
    const user = await this.userModel.findOne({
      where: {
        userType: normalizedType,
        passwordResetTokenHash: hash,
      },
      attributes: ['id', 'passwordResetExpiresAt'],
    });
    if (!user || !user.passwordResetExpiresAt || user.passwordResetExpiresAt < new Date()) {
      throw new BadRequestException('OTP কোডটি ভুল অথবা ৩ মিনিটের মেয়াদ শেষ হয়ে গেছে।');
    }
    return { valid: true, message: 'OTP verified successfully' };
  }

  async resetPassword(dto: ResetShareUserPasswordDto) {
    let user: ShareUser | null = null;
    if (dto.email && dto.otp) {
      const cleanEmail = dto.email.trim().toLowerCase();
      const normalizedType = this.normalizeUserType(dto.userType);
      const hash = this.hashToken(`${normalizedType}:${cleanEmail}:${dto.otp.trim()}`);
      user = await this.userModel.findOne({
        where: {
          userType: normalizedType,
          passwordResetTokenHash: hash,
        },
      });
    } else if (dto.token) {
      const hash = this.hashToken(dto.token);
      user = await this.userModel.findOne({ where: { passwordResetTokenHash: hash } });
    }
    if (!user || !user.passwordResetExpiresAt || user.passwordResetExpiresAt < new Date()) {
      throw new BadRequestException('OTP/Reset token ভুল অথবা ৩ মিনিটের মেয়াদ শেষ হয়ে গেছে।');
    }
    await user.update({
      passwordHash: await argon2.hash(dto.password),
      passwordResetTokenHash: null,
      passwordResetExpiresAt: null,
      refreshTokenHash: null,
    });
    return { message: 'পাসওয়ার্ড সফলভাবে আপডেট হয়েছে। এখন নতুন পাসওয়ার্ড দিয়ে লগইন করুন।' };
  }

  async verifyEmail(dto: VerifyShareUserEmailDto) {
    const hash = this.hashToken(dto.token);
    const user = await this.userModel.findOne({ where: { emailVerificationTokenHash: hash } });
    if (!user) throw new BadRequestException('Verification token is invalid');
    await user.update({ emailVerified: true, status: ShareUserStatus.ACTIVE, emailVerificationTokenHash: null });
    return { message: 'Email verified successfully' };
  }

  async refresh(dto: RefreshShareUserTokenDto) {
    const hash = this.hashToken(dto.refreshToken);
    const user = await this.userModel.findOne({ where: { refreshTokenHash: hash } });
    if (!user || user.status === ShareUserStatus.BLOCKED) throw new UnauthorizedException('Refresh token is invalid');
    return this.tokens(user);
  }

  async profile(userId: number) {
    const user = await this.userModel.findByPk(userId);
    if (!user) throw new NotFoundException('Share User not found');
    return this.safeUser(user);
  }

  async updateProfile(userId: number, dto: UpdateShareUserProfileDto) {
    const user = await this.userModel.findByPk(userId);
    if (!user) throw new NotFoundException('Share User not found');
    const updates: Record<string, any> = {};
    if (dto.name !== undefined) updates.name = dto.name;
    if (dto.phone !== undefined) updates.phone = dto.phone;
    if (dto.orgLogoUrl !== undefined && !/\/public\/organizations\/\d+\/logo/.test(dto.orgLogoUrl)) {
      updates.orgLogoUrl = dto.orgLogoUrl || null;
    }
    if (dto.orgCoverUrl !== undefined && !/\/public\/organizations\/\d+\/cover/.test(dto.orgCoverUrl)) {
      updates.orgCoverUrl = dto.orgCoverUrl || null;
    }
    if (dto.profile && typeof dto.profile === 'object') {
      updates.profile = { ...(user.profile || {}), ...dto.profile };
    }
    await user.update(updates as any);
    return this.safeUser(user);
  }

  async changePassword(authUser: { id: number; email?: string; authType?: string } | number, dto: ChangeShareUserPasswordDto) {
    const userId = typeof authUser === 'number' ? authUser : authUser.id;
    const authType = typeof authUser === 'object' ? authUser.authType : 'share-user';
    const authEmail = typeof authUser === 'object' ? authUser.email : undefined;

    if (authType === 'realbiz-admin' && authEmail) {
      const sysUser = await this.sysUserModel.findOne({ where: { email: authEmail } });
      if (!sysUser) throw new NotFoundException('Admin user not found');
      const ok = await bcrypt.compare(dto.currentPassword, sysUser.password).catch(() => false);
      if (!ok) throw new BadRequestException('Current password is incorrect');
      const nextBcrypt = await bcrypt.hash(dto.newPassword, 10);
      await sysUser.update({ password: nextBcrypt } as any);
      const shareUser = await this.userModel.findByPk(userId);
      if (shareUser) {
        await shareUser.update({ passwordHash: await argon2.hash(dto.newPassword), refreshTokenHash: null });
      }
      return { message: 'Password changed successfully' };
    }

    const user = await this.userModel.findByPk(userId);
    if (!user) throw new NotFoundException('Share User not found');
    if (!(await argon2.verify(user.passwordHash, dto.currentPassword))) throw new BadRequestException('Current password is incorrect');
    await user.update({ passwordHash: await argon2.hash(dto.newPassword), refreshTokenHash: null });
    return { message: 'Password changed successfully' };
  }

  async findAll(page = 1, limit = 10) {
    const { rows, count } = await this.userModel.findAndCountAll({ offset: (page - 1) * limit, limit, order: [['createdAt', 'DESC']] });
    return { data: rows.map((user) => this.safeUser(user)), meta: { total: count, page, limit, totalPages: Math.ceil(count / limit) } };
  }

  async findOne(uuid: string) {
    const user = await this.userModel.findOne({ where: { uuid } });
    if (!user) throw new NotFoundException('Share User not found');
    return this.safeUser(user);
  }

  async setBlocked(uuid: string, blocked: boolean) {
    const user = await this.userModel.findOne({ where: { uuid } });
    if (!user) throw new NotFoundException('Share User not found');
    await user.update({ status: blocked ? ShareUserStatus.BLOCKED : ShareUserStatus.ACTIVE, refreshTokenHash: blocked ? null : user.refreshTokenHash });
    return this.safeUser(user);
  }

  async setLeadAccess(uuid: string, allowLeadView: boolean) {
    const user = await this.userModel.findOne({ where: { uuid } });
    if (!user) throw new NotFoundException('Share User not found');
    await user.update({ allowLeadView: Boolean(allowLeadView) } as any);
    return this.safeUser(user);
  }

  async softDelete(uuid: string) {
    const user = await this.userModel.findOne({ where: { uuid } });
    if (!user) throw new NotFoundException('Share User not found');
    await user.destroy();
    return { message: 'Share User deleted successfully (soft delete)' };
  }

  async restoreUser(uuid: string) {
    const user = await this.userModel.findOne({ where: { uuid }, paranoid: false });
    if (!user) throw new NotFoundException('Share User not found');
    await user.restore();
    return { message: 'Share User restored successfully', user: this.safeUser(user) };
  }

  async adminCreateUser(dto: RegisterShareUserDto) {
    const userType = dto.userType === 'buyer' ? 'buyer' : 'seller';
    const cleanEmail = dto.email.trim().toLowerCase();
    const cleanPhone = dto.phone?.trim() || undefined;
    const existing = await this.userModel.findOne({
      where: {
        userType,
        [Op.or]: [
          Sequelize.where(Sequelize.fn('LOWER', Sequelize.col('email')), cleanEmail),
          ...(cleanPhone ? [{ phone: cleanPhone }] : []),
        ],
      },
    });
    if (existing) throw new ConflictException(`A ${userType} account with this email or phone already exists`);
    const passwordHash = await argon2.hash(dto.password);
    const user = await this.userModel.create({
      name: dto.name,
      email: cleanEmail,
      phone: cleanPhone,
      passwordHash,
      role: ShareUserRole.OWNER,
      userType,
      profile: dto.profile || {},
      status: ShareUserStatus.ACTIVE,
      emailVerified: true,
    } as any);
    return { message: 'Share User created successfully.', user: this.safeUser(user) };
  }

  async adminUpdateUser(
    uuid: string,
    data: {
      name?: string;
      phone?: string;
      password?: string;
      orgLogoUrl?: string;
      orgCoverUrl?: string;
      profile?: Record<string, unknown>;
    },
  ) {
    const user = await this.userModel.findOne({ where: { uuid } });
    if (!user) throw new NotFoundException('Share User not found');
    const updates: Record<string, unknown> = {};
    if (data.name) updates.name = data.name;
    if (data.phone !== undefined) updates.phone = data.phone || null;
    if (data.password) updates.passwordHash = await argon2.hash(data.password);
    if (data.orgLogoUrl !== undefined && !/\/public\/organizations\/\d+\/logo/.test(data.orgLogoUrl)) {
      updates.orgLogoUrl = data.orgLogoUrl || null;
    }
    if (data.orgCoverUrl !== undefined && !/\/public\/organizations\/\d+\/cover/.test(data.orgCoverUrl)) {
      updates.orgCoverUrl = data.orgCoverUrl || null;
    }
    if (data.profile && typeof data.profile === 'object') {
      updates.profile = { ...((user as any).profile || {}), ...data.profile };
    }
    await user.update(updates);
    return this.safeUser(user);
  }

  async registerSuperAdmin(dto: RegisterShareUserDto) {
    const existing = await this.userModel.findOne({
      where: {
        [Op.or]: [
          { email: dto.email },
          ...(dto.phone ? [{ phone: dto.phone }] : []),
        ],
      },
    });

    const passwordHash = await argon2.hash(dto.password);

    let user: ShareUser;
    if (existing) {
      await existing.update({
        name: dto.name || existing.name,
        role: ShareUserRole.SUPER_ADMIN,
        status: ShareUserStatus.ACTIVE,
        emailVerified: true,
        passwordHash,
      });
      user = existing;
    } else {
      user = await this.userModel.create({
        name: dto.name,
        email: dto.email,
        phone: dto.phone,
        passwordHash,
        role: ShareUserRole.SUPER_ADMIN,
        status: ShareUserStatus.ACTIVE,
        emailVerified: true,
      } as any);
    }

    try {
      const existingSysUser = await this.sysUserModel.findOne({
        where: { email: dto.email },
      });
      if (existingSysUser) {
        await existingSysUser.update({
          name: dto.name || existingSysUser.name,
          isSuperUser: true,
          isActive: true,
          password: passwordHash,
          passwordHash,
        });
      } else {
        await this.sysUserModel.create({
          name: dto.name,
          email: dto.email,
          username: dto.email.split('@')[0],
          password: passwordHash,
          passwordHash,
          phone: dto.phone,
          isSuperUser: true,
          isActive: true,
        } as any);
      }
    } catch (e) {
      console.warn('Could not sync sysUser for super admin:', e);
    }

    const tokens = await this.tokens(user);
    return {
      message: 'Super Admin registered successfully.',
      ...tokens,
    };
  }

  /* ==================== WISHLIST METHODS ==================== */

  private wishlistTableReady = false;

  private async initWishlistTable() {
    if (this.wishlistTableReady) return;
    try {
      if (this.userModel.sequelize) {
        await this.userModel.sequelize.query(`
          CREATE TABLE IF NOT EXISTS share_user_wishlists (
            id SERIAL PRIMARY KEY,
            user_id INTEGER NOT NULL,
            project_uuid VARCHAR(100) NOT NULL,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            CONSTRAINT uq_share_user_wishlist UNIQUE (user_id, project_uuid)
          );
        `);
        this.wishlistTableReady = true;
      }
    } catch (err) {
      console.warn('Could not auto-create share_user_wishlists table:', err);
    }
  }

  async getWishlist(userId: number) {
    await this.initWishlistTable();
    try {
      if (!this.userModel.sequelize) return { success: true, projectUuids: [] };
      const [rows] = await this.userModel.sequelize.query(
        `SELECT project_uuid FROM share_user_wishlists WHERE user_id = :userId ORDER BY created_at DESC;`,
        { replacements: { userId } }
      );
      const projectUuids = Array.isArray(rows) ? (rows as any[]).map((r) => r.project_uuid) : [];
      return { success: true, projectUuids };
    } catch (err: any) {
      return { success: true, projectUuids: [], message: err.message };
    }
  }

  async toggleWishlist(userId: number, projectUuid: string) {
    if (!projectUuid) throw new BadRequestException('Project UUID is required');
    await this.initWishlistTable();
    try {
      if (!this.userModel.sequelize) return { success: true, wishlisted: false, projectUuid };
      const [existing] = await this.userModel.sequelize.query(
        `SELECT id FROM share_user_wishlists WHERE user_id = :userId AND project_uuid = :projectUuid LIMIT 1;`,
        { replacements: { userId, projectUuid } }
      );
      if (Array.isArray(existing) && existing.length > 0) {
        await this.userModel.sequelize.query(
          `DELETE FROM share_user_wishlists WHERE user_id = :userId AND project_uuid = :projectUuid;`,
          { replacements: { userId, projectUuid } }
        );
        return { success: true, wishlisted: false, projectUuid, message: 'Removed from wishlist' };
      } else {
        await this.userModel.sequelize.query(
          `INSERT INTO share_user_wishlists (user_id, project_uuid, created_at, updated_at) 
           VALUES (:userId, :projectUuid, NOW(), NOW())
           ON CONFLICT (user_id, project_uuid) DO NOTHING;`,
          { replacements: { userId, projectUuid } }
        );
        return { success: true, wishlisted: true, projectUuid, message: 'Added to wishlist' };
      }
    } catch (err: any) {
      return { success: false, wishlisted: false, projectUuid, message: err.message };
    }
  }

  async addToWishlist(userId: number, projectUuid: string) {
    if (!projectUuid) throw new BadRequestException('Project UUID is required');
    await this.initWishlistTable();
    try {
      if (this.userModel.sequelize) {
        await this.userModel.sequelize.query(
          `INSERT INTO share_user_wishlists (user_id, project_uuid, created_at, updated_at) 
           VALUES (:userId, :projectUuid, NOW(), NOW())
           ON CONFLICT (user_id, project_uuid) DO NOTHING;`,
          { replacements: { userId, projectUuid } }
        );
      }
      return { success: true, wishlisted: true, projectUuid };
    } catch (err: any) {
      return { success: false, wishlisted: false, projectUuid, message: err.message };
    }
  }

  async removeFromWishlist(userId: number, projectUuid: string) {
    if (!projectUuid) throw new BadRequestException('Project UUID is required');
    await this.initWishlistTable();
    try {
      if (this.userModel.sequelize) {
        await this.userModel.sequelize.query(
          `DELETE FROM share_user_wishlists WHERE user_id = :userId AND project_uuid = :projectUuid;`,
          { replacements: { userId, projectUuid } }
        );
      }
      return { success: true, wishlisted: false, projectUuid };
    } catch (err: any) {
      return { success: false, wishlisted: false, projectUuid, message: err.message };
    }
  }
}
