import { validationSchema } from './validation.schema';

/** Smallest env that passes every required rule except the ones a test adds or removes. */
const requiredEnv: Record<string, string> = {
    API_PORT: '3002',
    API_PREFIX: '/api/v1',
    SWAGGER_ENABLE: '1',
    SWAGGER_PREFIX: '/',
    SWAGGER_USER: 'admin',
    SWAGGER_PASSWORD: 'admin',
    FRONTEND_URL: 'http://localhost:3000/vocab-trainer',
    CLOUDINARY_URL: 'cloudinary://key:secret@cloud',
    PASSENGERS_ALLOWED: 'yes',
    DATABASE_URL: 'postgresql://admin:admin@localhost:5433/vocab_db',
    JWT_SECRET: 'secret',
    JWT_ISSUER: 'issuer',
    AUTH0_ISSUER: 'https://tenant.auth0.com/',
    AUTH0_AUDIENCE: 'https://api.example.com',
    RESEND_API_KEY: 'resend-key',
    FCM_PROJECT_ID: 'project',
    FCM_CLIENT_EMAIL: 'svc@project.iam.gserviceaccount.com',
    FCM_PRIVATE_KEY: 'key',
    REDIS_URL: 'redis://localhost:6379',
};

function validate(env: Record<string, string>): string[] {
    const { error } = validationSchema.validate(env, { abortEarly: false });

    return error ? error.details.map((detail) => detail.path.join('.')) : [];
}

describe('validationSchema', () => {
    it('accepts an env without APP_URL', () => {
        // Act
        const failingPaths = validate(requiredEnv);

        // Assert
        expect(failingPaths).toEqual([]);
    });
});
