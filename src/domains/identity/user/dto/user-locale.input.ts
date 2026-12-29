import { AppLocale, SUPPORTED_APP_LOCALES } from '@/shared/utils/locale.util';
import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class UserLocaleInput {
    @ApiProperty({ description: 'UI language to save for the signed-in user', enum: SUPPORTED_APP_LOCALES, example: 'vi' })
    @IsIn(SUPPORTED_APP_LOCALES)
    public readonly locale: AppLocale;
}
