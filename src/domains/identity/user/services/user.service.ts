import { IResponse } from '@/shared';
import type { AppLocale } from '@/shared/utils/locale.util';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { User, UserRole } from '@prisma/client';
import { Auth0ManagementService } from '../../auth0-management';
import { UserDto, UserInput } from '../dto';
import { UserBadRequestException, UserNotFoundException, UserNotFoundInDatabaseException } from '../exceptions';
import { UserRepository } from '../repositories';

@Injectable()
export class UserService {
    public constructor(
        private readonly userRepository: UserRepository,
        private readonly auth0Management: Auth0ManagementService,
        private readonly configService: ConfigService,
    ) {}

    public async find(): Promise<IResponse<UserDto[]>> {
        const users = await this.userRepository.findAll();

        return {
            items: users.map((user) => new UserDto({ ...user })),
            statusCode: HttpStatus.OK,
        };
    }

    public async findOne(id: string): Promise<UserDto> {
        const user = await this.userRepository.findById(id);

        if (!user) {
            throw new UserNotFoundException(id);
        }

        return new UserDto({ ...user });
    }

    /**
     * Admin create. Auth0 owns the credentials: the backend creates the password login for `email` and writes its Identity at
     * once, then Auth0 emails the new User a link to set their own password. No password passes through this server.
     */
    public async create(createUserData: UserInput): Promise<UserDto> {
        const { email, firstName, lastName, phone, avatar, role } = createUserData;
        const normalizedEmail = email.trim().toLowerCase();

        if (await this.userRepository.findByEmailIgnoreCase(normalizedEmail)) {
            throw new UserBadRequestException('A user with this email already exists');
        }

        const issuer = this.configService.get<string>('auth0.issuer') ?? '';
        const subject = await this.auth0Management.createPasswordUser(normalizedEmail);
        if (!subject) {
            throw new UserBadRequestException('A login with this email already exists');
        }

        let user: User;
        try {
            user = await this.userRepository.create({
                email: normalizedEmail,
                firstName,
                lastName,
                phone,
                avatar,
                role: role ?? UserRole.MEMBER,
                isActive: true,
                identities: { create: { issuer, subject } },
            });
        } catch (error: unknown) {
            // Without the User row the new login would be an orphan nobody can use, so remove it again.
            await this.auth0Management.deleteUser(subject);
            throw error;
        }

        await this.auth0Management.sendPasswordSetEmail(normalizedEmail);

        return new UserDto({
            ...user,
        });
    }

    public async update(updateUserData: UserInput): Promise<UserDto> {
        const { id, email, firstName, lastName, phone, avatar, role, isActive } = updateUserData;

        if (!id) {
            throw new UserBadRequestException('User ID is required for update');
        }

        const existingUser = await this.userRepository.findById(id);

        if (!existingUser) {
            throw new UserBadRequestException('User not found');
        }

        // Auth0 owns the login email, so it cannot be changed through this endpoint.
        if (email && email !== existingUser.email) {
            throw new UserBadRequestException('The email is managed by Auth0');
        }

        const updateData = {
            ...(email !== undefined && { email }),
            ...(firstName !== undefined && { firstName }),
            ...(lastName !== undefined && { lastName }),
            ...(phone !== undefined && { phone }),
            ...(avatar !== undefined && { avatar }),
            ...(role !== undefined && { role }),
            ...(isActive !== undefined && { isActive }),
            // A deactivated user must not keep API keys, or they would still work for a locked account.
            ...(isActive === false && { apiKeys: { deleteMany: {} } }),
        };

        const user = await this.userRepository.update(id, updateData);

        return new UserDto({
            ...user,
        });
    }

    public async deleteSelf(id: string): Promise<UserDto> {
        const existingUser = await this.userRepository.findById(id);
        if (!existingUser) {
            throw new UserNotFoundInDatabaseException();
        }

        const user = await this.userRepository.update(id, { isActive: false, apiKeys: { deleteMany: {} } });

        return new UserDto({ ...user });
    }

    public async updateLocale(id: string, locale: AppLocale): Promise<UserDto> {
        const existingUser = await this.userRepository.findById(id);
        if (!existingUser) {
            throw new UserNotFoundInDatabaseException();
        }

        const user = await this.userRepository.update(id, { locale });

        return new UserDto(user);
    }
}
