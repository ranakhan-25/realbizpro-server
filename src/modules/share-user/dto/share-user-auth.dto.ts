import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';

export class RegisterShareUserDto {
  @ApiProperty() @IsString() @IsNotEmpty() name: string;
  @ApiProperty() @IsEmail() email: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() phone?: string;
  @ApiProperty({ minLength: 8 }) @IsString() @MinLength(8) password: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() userType?: string;
  @ApiProperty({ required: false }) @IsOptional() profile?: Record<string, any>;
}

export class LoginShareUserDto {
  @ApiProperty({ description: 'Email, username, or phone' })
  @IsString()
  @IsNotEmpty()
  email: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  password: string;

  @ApiProperty({ required: false, description: 'buyer or seller' })
  @IsOptional()
  @IsString()
  userType?: string;
}

export class ForgotShareUserPasswordDto {
  @ApiProperty() @IsEmail() email: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() userType?: string;
}

export class VerifyShareUserOtpDto {
  @ApiProperty() @IsEmail() email: string;
  @ApiProperty() @IsString() @IsNotEmpty() otp: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() userType?: string;
}

export class ResetShareUserPasswordDto {
  @ApiProperty({ required: false }) @IsOptional() @IsString() token?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsEmail() email?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() otp?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() userType?: string;
  @ApiProperty({ minLength: 8 }) @IsString() @MinLength(8) password: string;
}

export class VerifyShareUserEmailDto {
  @ApiProperty() @IsString() @IsNotEmpty() token: string;
}

export class UpdateShareUserProfileDto {
  @ApiProperty({ required: false }) @IsOptional() @IsString() name?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() phone?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() orgLogoUrl?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() orgCoverUrl?: string;
  @ApiProperty({ required: false }) @IsOptional() profile?: Record<string, any>;
}

export class ChangeShareUserPasswordDto {
  @ApiProperty() @IsString() @IsNotEmpty() currentPassword: string;
  @ApiProperty({ minLength: 8 }) @IsString() @MinLength(8) newPassword: string;
}

export class RefreshShareUserTokenDto {
  @ApiProperty() @IsString() @IsNotEmpty() refreshToken: string;
}
