import { AI_DISPATCH_LIMIT_KEYS, AI_DISPATCH_LIMIT_RANGES } from '@/domains/ai/constants/ai-dispatch.constant';
import { AI_PROVIDER_VALUES } from '@/domains/ai/constants/ai-provider.constant';
import { AI_TASK_CONFIG_PREFIX, isAiTask } from '@/domains/ai/constants/ai-task.constant';
import { JoiValidationPipe } from '@/shared';
import { Inject, Injectable, PipeTransform } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import * as Joi from 'joi';
import { ConfigInput } from '../dto';

// One validator for every AI provider key, so the allowed list has a single source. The label names the key in each message.
const aiProviderValue = (label: string): Joi.StringSchema =>
    Joi.string()
        .valid(...AI_PROVIDER_VALUES)
        .required()
        .messages({
            'string.base': `${label} must be a string`,
            'any.required': `${label} is required`,
            'any.only': `${label} must be one of: ${AI_PROVIDER_VALUES.map((provider) => `"${provider}"`).join(', ')}`,
        });

// One ai.task.<task> value: a provider from the list plus a non-empty model id. A task name that is not known is rejected.
const aiTaskValue = (task: string): Joi.Schema => {
    if (!isAiTask(task)) {
        return Joi.any()
            .required()
            .custom((_value, helpers) => helpers.error('any.invalid'))
            .messages({ 'any.required': 'Config value is required', 'any.invalid': `Unknown AI task: ${task}` });
    }

    return Joi.object({
        provider: aiProviderValue(`AI task ${task} provider`),
        model: Joi.string()
            .trim()
            .min(1)
            .required()
            .messages({
                'string.base': `AI task ${task} model must be a string`,
                'string.empty': `AI task ${task} model is required`,
                'string.min': `AI task ${task} model is required`,
                'any.required': `AI task ${task} model is required`,
            }),
    })
        .required()
        .messages({
            'object.base': `AI task ${task} must be an object with provider and model`,
            'any.required': `AI task ${task} must be an object with provider and model`,
        });
};

// One AI dispatcher limit (ai.jobs.maxRunning, ai.calls.maxConcurrent, ai.calls.maxPerMinute): a whole number in its range.
const aiDispatchLimitValue = (label: string, range: { min: number; max: number }): Joi.NumberSchema =>
    Joi.number()
        .integer()
        .min(range.min)
        .max(range.max)
        .required()
        .messages({
            'number.base': `${label} must be a whole number`,
            'number.integer': `${label} must be a whole number`,
            'number.min': `${label} must be between ${range.min} and ${range.max}`,
            'number.max': `${label} must be between ${range.min} and ${range.max}`,
            'any.required': `${label} is required`,
        });

const AI_DISPATCH_LIMIT_RULES = [
    { key: AI_DISPATCH_LIMIT_KEYS.maxRunning, label: 'AI jobs max running', range: AI_DISPATCH_LIMIT_RANGES.maxRunning },
    { key: AI_DISPATCH_LIMIT_KEYS.maxConcurrent, label: 'AI calls max concurrent', range: AI_DISPATCH_LIMIT_RANGES.maxConcurrent },
    { key: AI_DISPATCH_LIMIT_KEYS.maxPerMinute, label: 'AI calls max per minute', range: AI_DISPATCH_LIMIT_RANGES.maxPerMinute },
] as const;

@Injectable()
export class ConfigPipe extends JoiValidationPipe implements PipeTransform<unknown, ConfigInput> {
    public constructor(@Inject(REQUEST) private readonly request: { params: { key: string } }) {
        super();
    }

    public buildSchema(): Joi.Schema {
        const key = this.request?.params?.key;

        const baseSchema = Joi.object<ConfigInput>({
            value: Joi.any().required().messages({
                'any.required': 'Config value is required',
            }),
        });

        if (key === 'ai.provider') {
            return baseSchema.keys({ value: aiProviderValue('AI provider') });
        }

        if (key === 'ai.model') {
            return baseSchema.keys({
                value: Joi.string().required().messages({
                    'string.base': 'AI model must be a string',
                    'any.required': 'AI model is required',
                }),
            });
        }

        if (key === 'ai.chat.provider') {
            return baseSchema.keys({ value: aiProviderValue('AI chat provider') });
        }

        if (key === 'ai.chat.model') {
            return baseSchema.keys({
                value: Joi.string().required().messages({
                    'string.base': 'AI chat model must be a string',
                    'any.required': 'AI chat model is required',
                }),
            });
        }

        if (key === 'ai.audio.provider') {
            return baseSchema.keys({ value: aiProviderValue('AI audio provider') });
        }

        if (key === 'ai.audio.model') {
            return baseSchema.keys({
                value: Joi.string().required().messages({
                    'string.base': 'AI audio model must be a string',
                    'any.required': 'AI audio model is required',
                }),
            });
        }

        const dispatchLimit = AI_DISPATCH_LIMIT_RULES.find((rule) => rule.key === key);
        if (dispatchLimit) {
            return baseSchema.keys({ value: aiDispatchLimitValue(dispatchLimit.label, dispatchLimit.range) });
        }

        if (key?.startsWith(AI_TASK_CONFIG_PREFIX)) {
            return baseSchema.keys({ value: aiTaskValue(key.slice(AI_TASK_CONFIG_PREFIX.length)) });
        }

        return baseSchema;
    }

    public transform(value: unknown): ConfigInput {
        const transformed = super.transform(value) as { value: unknown };
        return {
            value: transformed.value as Prisma.InputJsonValue,
        };
    }
}
