import {
  IsBoolean,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MinLength,
} from 'class-validator';

export class RegisterDto {
  @IsNotEmpty({ message: 'Full Name is required' })
  @IsString({ message: 'Full Name must be a string' })
  @Length(2, 120, { message: 'Full Name must be between 2 and 120 characters' })
  fullName: string;

  @IsNotEmpty({ message: 'Email address is required' })
  @IsEmail({}, { message: 'Please provide a valid email address' })
  email: string;

  @IsNotEmpty({ message: 'Password is required' })
  @MinLength(8, { message: 'Password must be at least 8 characters long' })
  @Matches(/^(?=.*[A-Za-z])(?=.*\d)/, {
    message: 'Password must contain at least one letter and one number',
  })
  password: string;

  @IsOptional()
  @IsString({ message: 'Phone number must be a string' })
  phoneNumber?: string;

  @IsOptional()
  @IsString({ message: 'Phone country code must be a string' })
  phoneCountryCode?: string;

  @IsOptional()
  @IsUUID('4', { message: 'organizationId must be a valid UUID' })
  organizationId?: string;

  @IsOptional()
  @IsString({ message: 'organizationSlug must be a string' })
  organizationSlug?: string;

  @IsOptional()
  @IsString({ message: 'Organization Name must be a string' })
  organizationName?: string;

  @IsOptional()
  @IsBoolean({ message: 'marketingOptIn must be a boolean' })
  marketingOptIn?: boolean;
}

