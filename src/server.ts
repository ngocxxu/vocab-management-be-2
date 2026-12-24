/// <reference path="./types/express.d.ts" />
// eslint-disable-next-line import/no-unassigned-import
import './instrument';
// eslint-disable-next-line import/no-unassigned-import
import './sentry-shutdown';

import { MCP_METADATA_PATH } from '@/domains/mcp/constants';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as Sentry from '@sentry/nestjs';
import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { nanoid } from 'nanoid';

import { ApplicationModule } from './app/application.module';
import { HttpExceptionFilter, PrismaExceptionFilter } from './common/filters';
import { buildHttpErrorBody } from './common/http/error-response.util';
import { WinstonLogger } from './common/logger/winston.logger';
import { SharedModule, LogInterceptor, LoggerService, RedisIoAdapter, createBasicAuthMiddleware } from './shared';

const API_DEFAULT_PORT = 3002;
const API_DEFAULT_PREFIX = '/api/v1/';

const SWAGGER_TITLE = 'Passenger API';
const SWAGGER_DESCRIPTION = 'API used for passenger management';

const DEFAULT_MAX_FILE_SIZE = 10 * 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT = 5 * 60 * 1000;

function parseIntEnv(key: string, defaultValue: number): number {
    return parseInt(process.env[key] || defaultValue.toString(), 10);
}

function getFileSizeInMB(bytes: number): number {
    return Math.round(bytes / 1024 / 1024);
}

function getCorsOptions() {
    const isDevelopment = process.env.NODE_ENV !== 'production';
    const allowedOrigins = process.env.API_CORS_ORIGINS?.split(',') || [];

    const commonHeaders = ['Content-Type', 'X-Requested-With'];

    if (isDevelopment) {
        return {
            origin: true,
            credentials: true,
            methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
            allowedHeaders: commonHeaders,
        };
    }

    return {
        origin: allowedOrigins.length > 0 ? allowedOrigins : false,
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
        allowedHeaders: commonHeaders,
    };
}

/**
 * Serves the API docs. A non-root prefix gets basic auth on the UI and its JSON/YAML
 * specs. A root prefix stays unprotected: guarding '/' would lock the whole API.
 */
function createSwagger(app: INestApplication, winstonLogger: WinstonLogger) {
    const prefix = process.env.SWAGGER_PREFIX || '/';
    const options = new DocumentBuilder().setTitle(SWAGGER_TITLE).setDescription(SWAGGER_DESCRIPTION).addBearerAuth().build();

    if (prefix === '/') {
        winstonLogger.logWarn('Swagger is served at the root path without basic auth; set SWAGGER_PREFIX to a non-root path to protect it');
    } else {
        app.use([prefix, `${prefix}-json`, `${prefix}-yaml`], createBasicAuthMiddleware(process.env.SWAGGER_USER, process.env.SWAGGER_PASSWORD));
    }

    const document = SwaggerModule.createDocument(app, options);
    SwaggerModule.setup(prefix, app, document);
}

/**
 * Reduce a request URL to its path, dropping the query string.
 *
 * Query strings carry tokens, signed URL parameters and search terms, and this
 * value is attached to the Sentry scope for every event captured during the
 * request. Named rather than inlined so it reads as a decision.
 */
function toPathWithoutQuery(url: string): string {
    const queryStart = url.indexOf('?');

    return queryStart === -1 ? url : url.slice(0, queryStart);
}

function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
    const header = req.headers['x-request-id'];
    const fromHeader = typeof header === 'string' ? header : Array.isArray(header) ? header[0] : undefined;
    const trimmed = fromHeader?.trim();
    req.requestId = trimmed && trimmed.length > 0 ? trimmed : `req_${Date.now()}_${nanoid(7)}`;
    Sentry.setTag('request_id', req.requestId);
    Sentry.setContext('request_metadata', {
        method: req.method,
        path: toPathWithoutQuery(req.originalUrl),
        requestId: req.requestId,
    });
    next();
}

function createMulterMiddleware(maxFileSize: number, winstonLogger: WinstonLogger) {
    const upload = multer({
        storage: multer.memoryStorage(),
        limits: {
            fileSize: maxFileSize,
            fieldSize: maxFileSize,
        },
    }).single('file');

    return (req: Request, res: Response, next: NextFunction): void => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-call
        upload(req, res, (err: unknown) => {
            if (err) {
                if (err instanceof multer.MulterError) {
                    if (err.code === 'LIMIT_FILE_SIZE') {
                        winstonLogger.logWarn(`File size limit exceeded: ${req.method} ${req.path}`, {
                            statusCode: 413,
                            method: req.method,
                            path: toPathWithoutQuery(req.originalUrl),
                            requestId: req.requestId,
                        });
                        const detail = `File size exceeds the maximum allowed limit of ${maxFileSize} bytes (${getFileSizeInMB(maxFileSize)}MB)`;
                        return res.status(413).json(buildHttpErrorBody(413, detail, req));
                    }
                    winstonLogger.logError(`Multer error: ${err.code} - ${err.message}`, undefined, {
                        statusCode: 400,
                        method: req.method,
                        path: toPathWithoutQuery(req.originalUrl),
                        requestId: req.requestId,
                    });
                    return res.status(400).json(buildHttpErrorBody(400, err.message, req));
                }
                const errorMessage = err instanceof Error ? err.message : 'Unknown error';
                winstonLogger.logError(`File upload error: ${errorMessage}`, undefined, {
                    method: req.method,
                    path: toPathWithoutQuery(req.originalUrl),
                    requestId: req.requestId,
                });
                return next(err);
            }
            next();
        });
    };
}

function createTimeoutMiddleware(timeoutMs: number, winstonLogger: WinstonLogger) {
    return (req: Request, res: Response, next: NextFunction): void => {
        req.setTimeout(timeoutMs, () => {
            winstonLogger.logWarn(`Request timeout after ${timeoutMs}ms: ${req.method} ${req.path}`, {
                statusCode: 408,
                method: req.method,
                path: toPathWithoutQuery(req.originalUrl),
                requestId: req.requestId,
            });
            if (!res.headersSent) {
                res.status(408).json(buildHttpErrorBody(408, 'Request took too long to process', req));
            }
        });
        next();
    };
}

async function bootstrap(): Promise<void> {
    const app = await NestFactory.create(ApplicationModule, {
        bufferLogs: true,
        logger: false,
    });

    const winstonLogger = app.get(WinstonLogger);
    app.useLogger(winstonLogger);

    // Rooms and emits go through Redis so every pod can reach every socket (two replicas).
    const redisIoAdapter = new RedisIoAdapter(app, app.get(LoggerService));
    redisIoAdapter.connectToRedis();
    app.useWebSocketAdapter(redisIoAdapter);

    // Docker sends SIGTERM on every rolling deploy. Without this, onModuleDestroy
    // never runs (dead clearInterval / drain-loop code), and sentry-shutdown.ts's
    // own SIGTERM listener becomes the only one — leaving Nest to rely on the
    // default Node SIGTERM exit, which never comes because a listener now exists.
    app.enableShutdownHooks();

    app.useGlobalPipes(
        new ValidationPipe({
            // whitelist: true, // TODO: Enable this once all endpoints are updated to properly use DTOs and validation decorators
            forbidNonWhitelisted: true,
            transform: true,
        }),
    );

    app.useGlobalFilters(new PrismaExceptionFilter(winstonLogger), new HttpExceptionFilter(winstonLogger));

    app.enableCors(getCorsOptions());

    app.use(requestIdMiddleware);

    const maxFileSize = parseIntEnv('MAX_FILE_SIZE', DEFAULT_MAX_FILE_SIZE);
    const requestTimeout = parseIntEnv('REQUEST_TIMEOUT', DEFAULT_REQUEST_TIMEOUT);

    app.use(createMulterMiddleware(maxFileSize, winstonLogger));

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
    const expressApp = app.getHttpAdapter().getInstance();
    // Without trusting the proxy (Traefik), every anonymous caller shares the proxy IP in the throttler.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
    expressApp.set('trust proxy', app.get(ConfigService).getOrThrow<number>('app.trustProxyHops'));
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
    expressApp.use(createTimeoutMiddleware(requestTimeout, winstonLogger));

    // The protected-resource metadata lives at the origin root (RFC 9728), outside the API prefix.
    app.setGlobalPrefix(process.env.API_PREFIX || API_DEFAULT_PREFIX, { exclude: [MCP_METADATA_PATH] });

    if (process.env.SWAGGER_ENABLE === '1') {
        createSwagger(app, winstonLogger);
    }

    const logInterceptor = app.select(SharedModule).get(LogInterceptor);
    app.useGlobalInterceptors(logInterceptor);

    const port = process.env.API_PORT || API_DEFAULT_PORT;
    const host = '0.0.0.0';
    await app.listen(port, host);

    winstonLogger.log(`Application is running on: http://${host}:${port}`);
}

bootstrap().catch((err: unknown) => {
    const fatal = new WinstonLogger();
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    fatal.logError(message, stack, { phase: 'bootstrap' });
    process.exit(1);
});
