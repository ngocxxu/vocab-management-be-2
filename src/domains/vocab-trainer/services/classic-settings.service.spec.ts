import { ClassicSettingsService } from './classic-settings.service';

describe('ClassicSettingsService', () => {
    const store = new Map<string, unknown>();
    // A fake ConfigService that keeps the values in memory. These functions have nothing to await, which rules out `async`.
    const configService = {
        // eslint-disable-next-line @typescript-eslint/promise-function-async
        getConfig: jest.fn((_userId: string | null, key: string) => Promise.resolve(store.get(key) ?? null)),
        // eslint-disable-next-line @typescript-eslint/promise-function-async
        setUserConfig: jest.fn((_userId: string, key: string, value: unknown) => {
            store.set(key, value);

            return Promise.resolve();
        }),
    };
    const service = new ClassicSettingsService(configService as never);

    beforeEach(() => {
        store.clear();
        jest.clearAllMocks();
    });

    describe('getSettings', () => {
        test('falls back to MIXED, the behaviour before this setting existed, when nothing is stored', async () => {
            // Act
            const settings = await service.getSettings('u1');

            // Assert
            expect(settings).toEqual({ direction: 'MIXED' });
        });

        test('reads a setting saved under the old field name, without a save', async () => {
            // Arrange: the shape saved before the field was renamed to direction
            store.set('classic.settings', { fillInBlankDirection: 'SOURCE_TO_TARGET' });

            // Act
            const settings = await service.getSettings('u1');

            // Assert
            expect(settings).toEqual({ direction: 'SOURCE_TO_TARGET' });
        });

        test('returns the direction the user stored', async () => {
            // Arrange
            store.set('classic.settings', { direction: 'TARGET_TO_SOURCE' });

            // Act
            const settings = await service.getSettings('u1');

            // Assert
            expect(settings).toEqual({ direction: 'TARGET_TO_SOURCE' });
            expect(configService.getConfig).toHaveBeenCalledWith('u1', 'classic.settings');
        });

        test.each([
            ['a string', 'oops'],
            ['an unknown direction', { direction: 'SIDEWAYS' }],
            ['an unknown key', { direction: 'SOURCE_TO_TARGET', surprise: true }],
        ])('a stored value that is %s is ignored: MIXED is used', async (_name, stored) => {
            // Arrange
            store.set('classic.settings', stored);

            // Act
            const settings = await service.getSettings('u1');

            // Assert
            expect(settings).toEqual({ direction: 'MIXED' });
        });
    });

    describe('updateSettings', () => {
        test('saves the direction under the user config key and returns it', async () => {
            // Act
            const settings = await service.updateSettings('u1', 'SOURCE_TO_TARGET');

            // Assert
            expect(configService.setUserConfig).toHaveBeenCalledWith('u1', 'classic.settings', { direction: 'SOURCE_TO_TARGET' });
            expect(settings).toEqual({ direction: 'SOURCE_TO_TARGET' });
        });

        test('a later read returns the saved direction', async () => {
            // Arrange
            await service.updateSettings('u1', 'TARGET_TO_SOURCE');

            // Act
            const settings = await service.getSettings('u1');

            // Assert
            expect(settings).toEqual({ direction: 'TARGET_TO_SOURCE' });
        });
    });
});
