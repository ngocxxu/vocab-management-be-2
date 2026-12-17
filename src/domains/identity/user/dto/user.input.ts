import { PickType } from '@nestjs/swagger';
import { UserDto } from './user.dto';

export class UserInput extends PickType(UserDto, ['id', 'email', 'avatar', 'firstName', 'lastName', 'phone', 'role', 'isActive'] as const) {}
