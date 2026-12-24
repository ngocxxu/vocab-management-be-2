import { AI_TASK } from '@/domains/ai/constants/ai-task.constant';
import { AiTaskRunner } from '@/domains/ai/services/ai-task-runner.service';
import { findItemArray } from '@/domains/ai/utils/ai-items.util';
import { parseJsonOrThrow } from '@/domains/ai/utils/ai-json.util';
import { LoggerService } from '@/shared/services/logger.service';
import { describeError } from '@/shared/utils/error-description.util';
import { Injectable } from '@nestjs/common';
import { normalizeSubjectName } from '../utils';

@Injectable()
export class AiSubjectService {
    public constructor(
        private readonly aiTaskRunner: AiTaskRunner,
        private readonly logger: LoggerService,
    ) {}

    public async suggestSubjects(textTarget: string, targetLanguageCode: string, userId?: string): Promise<string[]> {
        const prompt = this.buildPrompt(textTarget, targetLanguageCode);

        try {
            const raw = await this.aiTaskRunner.run(AI_TASK.SUBJECT_SUGGESTION, userId, {}, async ({ provider, options }) =>
                provider.generateContent(prompt, userId, { json: true, ...options }),
            );
            // Accept { items: [...] } (JSON mode) or a bare array
            const items = findItemArray(parseJsonOrThrow<unknown>(raw));

            if (!items) {
                this.logger.warn('AI returned no list for subject suggestions');
                return [];
            }

            return items
                .filter((item): item is string => typeof item === 'string' && item.trim().length >= 2)
                .map((name) => normalizeSubjectName(name))
                .filter((name) => name.length >= 2)
                .slice(0, 5);
        } catch (error) {
            this.logger.error(`Failed to generate subject suggestions: ${describeError(error)}`);
            return [];
        }
    }

    private buildPrompt(textTarget: string, targetLanguageCode: string): string {
        return `You are a vocabulary categorization expert.

Your task: Given a word or phrase in language "${targetLanguageCode}", suggest exactly 5 relevant subject/category names for vocabulary learning.

Word: "${textTarget}"
Language code: ${targetLanguageCode}

Steps:
1. Identify what "${textTarget}" means in ${targetLanguageCode}.
2. Based on that meaning, think of 5 specific vocabulary learning categories this word belongs to.

Rules for categories:
- Write all category names in ${targetLanguageCode}
- Short and specific (1-3 words)
- Concrete domains only — no vague abstractions like "Things", "General", "Misc"
- Think: animal types, body parts, professions, nature, technology, food, emotions, etc.

Output ONLY a JSON object with an "items" array of exactly 5 strings. No markdown, no code blocks:
{"items": ["...", "...", "...", "...", "..."]}`;
    }
}
