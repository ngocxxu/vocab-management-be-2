import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConfigDto } from '../dto';
import { ConfigBadRequestException, SystemConfigNotFoundException, UserConfigNotFoundException } from '../exceptions';
import { ConfigRepository } from '../repositories';

const MAX_BATCH_KEYS = 20;

/** AI provider and model choose what the platform pays for, so only an admin's system config may set them. */
const isSystemOnlyKey = (key: string): boolean => key.startsWith('ai.');

/**
 * Keys another module owns. That module writes them with compare-and-set, so the generic system PUT and DELETE refuse them and
 * a stale admin form cannot overwrite a value that is being changed.
 */
const MANAGED_SYSTEM_KEYS: ReadonlySet<string> = new Set(['ai.embedding']);

@Injectable()
export class ConfigService {
    public constructor(private readonly configRepository: ConfigRepository) {}

    public async getSystemConfig(key: string): Promise<ConfigDto> {
        if (!key || key.trim().length === 0) {
            throw new ConfigBadRequestException('Config key is required');
        }

        const config = await this.configRepository.findSystemConfig(key);

        if (!config) {
            throw new SystemConfigNotFoundException(key);
        }

        return new ConfigDto(config);
    }

    /** Reads many system configs in one query. A key that is not set maps to null, so the caller can use its env default. */
    public async getSystemConfigs(keysParam: string | undefined): Promise<Record<string, unknown>> {
        const keys = [
            ...new Set(
                (keysParam ?? '')
                    .split(',')
                    .map((key) => key.trim())
                    .filter((key) => key.length > 0),
            ),
        ];

        if (keys.length === 0) {
            throw new ConfigBadRequestException('Config keys are required');
        }

        if (keys.length > MAX_BATCH_KEYS) {
            throw new ConfigBadRequestException(`At most ${MAX_BATCH_KEYS} config keys per request`);
        }

        const configs = await this.configRepository.findSystemConfigs(keys);
        const valueByKey = new Map(configs.map((config) => [config.key, config.value]));

        return Object.fromEntries(keys.map((key) => [key, valueByKey.get(key) ?? null]));
    }

    public async getUserConfig(userId: string, key: string): Promise<ConfigDto> {
        if (!userId) {
            throw new ConfigBadRequestException('User ID is required');
        }

        if (!key || key.trim().length === 0) {
            throw new ConfigBadRequestException('Config key is required');
        }

        const config = await this.configRepository.findUserConfig(userId, key);

        if (!config) {
            throw new UserConfigNotFoundException(key);
        }

        return new ConfigDto(config);
    }

    public async getConfig(userId: string | null, key: string): Promise<unknown> {
        // User rows never override AI keys, including rows written before they were blocked.
        const config = await this.configRepository.findConfig(isSystemOnlyKey(key) ? null : userId, key);

        return config ? config.value : null;
    }

    public async setSystemConfig(key: string, value: Prisma.InputJsonValue): Promise<ConfigDto> {
        if (!key || key.trim().length === 0) {
            throw new ConfigBadRequestException('Config key is required');
        }

        if (value === null || value === undefined) {
            throw new ConfigBadRequestException('Config value is required');
        }

        if (MANAGED_SYSTEM_KEYS.has(key)) {
            throw new ConfigBadRequestException(`Config key "${key}" is changed through its own endpoint`);
        }

        const saved = await this.configRepository.upsertSystemConfig(key, value);
        return new ConfigDto(saved);
    }

    /**
     * Writes a system config only while it still holds `expected` (null: nothing stored yet). False means another writer
     * changed it first, so the caller must reload and decide again.
     */
    public async compareAndSetSystemConfig(key: string, expected: Prisma.InputJsonValue | null, next: Prisma.InputJsonValue): Promise<boolean> {
        return this.configRepository.compareAndSetSystemConfig(key, expected, next);
    }

    public async setUserConfig(userId: string, key: string, value: Prisma.InputJsonValue): Promise<ConfigDto> {
        if (!userId) {
            throw new ConfigBadRequestException('User ID is required');
        }

        if (!key || key.trim().length === 0) {
            throw new ConfigBadRequestException('Config key is required');
        }

        if (value === null || value === undefined) {
            throw new ConfigBadRequestException('Config value is required');
        }

        if (isSystemOnlyKey(key)) {
            throw new ConfigBadRequestException(`Config key "${key}" can only be set as a system config`);
        }

        const config = await this.configRepository.upsertUserConfig(userId, key, value);

        return new ConfigDto(config);
    }

    public async deleteSystemConfig(key: string): Promise<ConfigDto> {
        if (MANAGED_SYSTEM_KEYS.has(key)) {
            throw new ConfigBadRequestException(`Config key "${key}" is changed through its own endpoint`);
        }

        const config = await this.configRepository.findSystemConfigForUpdate(key);

        if (!config) {
            throw new SystemConfigNotFoundException(key);
        }

        const deletedConfig = await this.configRepository.deleteConfig(config.id);

        return new ConfigDto(deletedConfig);
    }

    public async deleteUserConfig(userId: string, key: string): Promise<ConfigDto> {
        const config = await this.configRepository.findUserConfigForUpdate(userId, key);

        if (!config) {
            throw new UserConfigNotFoundException(key);
        }

        const deletedConfig = await this.configRepository.deleteConfig(config.id);

        return new ConfigDto(deletedConfig);
    }
}
