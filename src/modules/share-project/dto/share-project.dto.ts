import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsDateString, IsEmail, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { Transform, Type } from 'class-transformer';

function parseMultipartArray({ value }: { value: unknown }) {
  if (typeof value !== 'string') return value;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : value;
  } catch {
    return value;
  }
}

export class ShareProjectAssetDto {
  @IsString() url: string;
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsString() altText?: string;
  @IsOptional() @IsString() fileType?: string;
  @IsOptional() @IsInt() sortOrder?: number;
}

export class CreateShareProjectDto {
  @ApiProperty() @IsString() @IsNotEmpty() name: string;
  @ApiProperty() @Type(() => Number) @IsInt() categoryId: number;
  @ApiProperty() @IsString() @IsNotEmpty() description: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() location?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() thumbnailUrl?: string;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0) totalInvestmentAmount: number;
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) totalShares: number;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) bookedShares?: number;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0) pricePerShare: number;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0) minimumInvestment: number;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) expectedAnnualReturn?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsDateString() startDate?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsDateString() endDate?: string;
  @ApiProperty({ required: false }) @IsOptional() @Transform(parseMultipartArray) @IsArray() images?: ShareProjectAssetDto[];
  @ApiProperty({ required: false }) @IsOptional() @Transform(parseMultipartArray) @IsArray() documents?: ShareProjectAssetDto[];
  @ApiProperty({ required: false }) @IsOptional() @IsString() creatorName?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() creatorEmail?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() creatorPhone?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() companyName?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() userType?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() nidNumber?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() profession?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() designation?: string;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsNumber() memberCount?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsString() communityRegNo?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() communityPurpose?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() businessType?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() tradeLicenseNo?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() tinBinNo?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() websiteUrl?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() socialLink?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() officeAddress?: string;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) approxSizeSqFt?: number;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) perSqFtRate?: number;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) totalApproxCost?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsString() landSize?: string;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) proposedFlats?: number;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) apartmentsPerFloor?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsString() landFacing?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() cornerPlot?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() nearbyFacilities?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() handoverDate?: string;
}

export class PublicCreateShareProjectDto {
  @ApiProperty() @IsString() @IsNotEmpty() name: string;
  @ApiProperty() @Type(() => Number) @IsInt() categoryId: number;
  @ApiProperty() @IsString() @IsNotEmpty() description: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() location?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() thumbnailUrl?: string;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0) totalInvestmentAmount: number;
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) totalShares: number;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) bookedShares?: number;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0) pricePerShare: number;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0) minimumInvestment: number;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) expectedAnnualReturn?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsDateString() startDate?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsDateString() endDate?: string;
  @ApiProperty({ required: false }) @IsOptional() @Transform(parseMultipartArray) @IsArray() images?: ShareProjectAssetDto[];
  @ApiProperty({ required: false }) @IsOptional() @Transform(parseMultipartArray) @IsArray() documents?: ShareProjectAssetDto[];
  @ApiProperty() @IsString() @IsNotEmpty() creatorName: string;
  @ApiProperty() @IsString() @IsNotEmpty() creatorEmail: string;
  @ApiProperty() @IsString() @IsNotEmpty() creatorPhone: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() creatorPassword?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() companyName?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() userType?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() nidNumber?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() profession?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() designation?: string;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsNumber() memberCount?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsString() communityRegNo?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() communityPurpose?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() businessType?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() tradeLicenseNo?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() tinBinNo?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() websiteUrl?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() socialLink?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() officeAddress?: string;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) approxSizeSqFt?: number;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) perSqFtRate?: number;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) totalApproxCost?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsString() landSize?: string;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) proposedFlats?: number;
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) apartmentsPerFloor?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsString() landFacing?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() cornerPlot?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() nearbyFacilities?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() handoverDate?: string;
}

export class PublicInvestmentRequestDto {
  @ApiProperty() @IsString() @IsNotEmpty() projectUuid: string;
  @ApiProperty() @IsString() @IsNotEmpty() name: string;
  @ApiProperty() @IsString() @IsNotEmpty() email: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() password?: string;
  @ApiProperty() @IsString() @IsNotEmpty() phone: string;
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) quantity: number;
  @ApiProperty({ required: false }) @IsOptional() @IsString() investorType?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() organizationName?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() organizationLocation?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() organizationPhone?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() representativePhone?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() tradeLicenseNumber?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() organizationRepresentativeName?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() organizationDesignation?: string;
}

export class UpdateShareProjectDto extends CreateShareProjectDto {}

export class RejectShareProjectDto {
  @ApiProperty() @IsString() @IsNotEmpty() reason: string;
}

export class CreateShareProjectCategoryDto {
  @ApiProperty() @IsString() @IsNotEmpty() code: string;
  @ApiProperty() @IsString() @IsNotEmpty() name: string;
  @ApiProperty({ required: false }) @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiProperty({ required: false }) @IsOptional() @IsString() coverImageUrl?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() defaultImageUrl?: string;
}

export class UpdateShareProjectCategoryDto {
  @ApiProperty({ required: false }) @IsOptional() @IsString() code?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() name?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiProperty({ required: false }) @IsOptional() @IsString() coverImageUrl?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() defaultImageUrl?: string;
}

export class RecordProjectViewDto {
  @ApiProperty({ required: false }) @IsOptional() @Type(() => Number) viewerId?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsString() visitorKey?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() viewerName?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() viewerEmail?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() viewerPhone?: string;
}

export class ToggleOwnerLeadPermitDto {
  @ApiProperty() @IsBoolean() allowOwnerLeadView: boolean;
}

export class ContactInquiryDto {
  @ApiProperty() @IsString() @IsNotEmpty() name: string;
  @ApiProperty() @IsString() @IsNotEmpty() phone: string;
  @ApiProperty() @IsEmail() @IsNotEmpty() email: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() address?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() message?: string;
}

export class InquiryDecisionDto {
  @ApiProperty({ enum: ['approved', 'denied'] })
  @IsString()
  @IsNotEmpty()
  @IsIn(['approved', 'denied'])
  status: 'approved' | 'denied';
}
