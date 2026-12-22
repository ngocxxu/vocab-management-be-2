import { UserRole } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import { McpTool, McpToolRegistry } from './mcp-tool-registry.service';

const SEARCH_TOOL = 'search_vocab_semantic';
const LIST_TOOL = 'list_vocab';
// Same cap that chat.processor.ts applies to every tool result.
const CHAT_TOOL_RESULT_LIMIT = 2000;

// A vocab shaped like VocabDto, with long explanations so its size is realistic.
function vocabEntry(id: string, targetLanguageCode: string, textTarget: string) {
    const explanation = 'Hello is a greeting used to start a conversation with someone you meet. '.repeat(4);
    const createdAt = new Date('2026-12-01T00:00:00Z');
    return {
        id,
        textSource: 'hello',
        sourceLanguageCode: 'en',
        targetLanguageCode,
        userId: 'user-1',
        languageFolderId: 'folder-1',
        createdAt,
        updatedAt: createdAt,
        textTargets: [
            {
                id: `${id}-target`,
                vocabId: id,
                textTarget,
                grammar: 'noun',
                explanationSource: explanation,
                explanationTarget: explanation,
                createdAt,
                updatedAt: createdAt,
            },
        ],
        masteryScore: 2,
        relatedWords: { synonyms: [], related: [] },
    };
}

function tenRows() {
    return Array.from({ length: 10 }, (_item, index) => vocabEntry(`vocab-${index}`, 'th', `คำ ${index}`));
}

type Dependency =
    | 'vocabRepository'
    | 'vocabRelatedWordRepository'
    | 'vocabMasteryService'
    | 'vocabService'
    | 'vocabTrainerRepository'
    | 'vocabTrainerService'
    | 'languageFolderRepository'
    | 'subjectRepository'
    | 'subjectService'
    | 'wordTypeService'
    | 'languageRepository'
    | 'userRepository'
    | 'notificationService'
    | 'reminderService';

// Builds the registry with only the services a test needs. Every other dependency is an empty stub.
function registryWith(deps: Partial<Record<Dependency, object>>): McpToolRegistry {
    const unused = {} as never;
    const pick = (key: Dependency): never => (deps[key] ?? unused) as never;
    return new McpToolRegistry(
        pick('vocabRepository'),
        pick('vocabRelatedWordRepository'),
        pick('vocabMasteryService'),
        pick('vocabService'),
        pick('vocabTrainerRepository'),
        pick('vocabTrainerService'),
        pick('languageFolderRepository'),
        pick('subjectRepository'),
        pick('subjectService'),
        pick('wordTypeService'),
        pick('languageRepository'),
        pick('userRepository'),
        pick('notificationService'),
        pick('reminderService'),
    );
}

function buildRegistry(found: unknown[] = [vocabEntry('vocab-1', 'th', 'สวัสดี')], vocabRepository: object = {}) {
    const vocabService = { searchSemantic: jest.fn().mockResolvedValue(found) };
    return { registry: registryWith({ vocabRepository, vocabService }), vocabService };
}

function getTool(registry: McpToolRegistry, name: string): McpTool {
    const tool = registry.getToolByName(name);
    if (!tool) throw new Error(`Tool ${name} is not registered`);
    return tool;
}

function getSearchTool(registry: McpToolRegistry): McpTool {
    return getTool(registry, SEARCH_TOOL);
}

describe('McpToolRegistry search_vocab_semantic', () => {
    it('is a read-only tool available to guests', () => {
        // Arrange
        const { registry } = buildRegistry();

        // Act
        const tool = getSearchTool(registry);

        // Assert
        expect(tool.minTier).toBe(UserRole.GUEST);
        expect(tool.isWrite).toBe(false);
        expect(registry.getToolsForTier(UserRole.GUEST)).toContain(tool);
    });

    it("searches the caller's vocab by meaning with the default limit and returns compact matches", async () => {
        // Arrange
        const { registry, vocabService } = buildRegistry();
        const tool = getSearchTool(registry);

        // Act
        const result = await tool.execute(tool.schema.parse({ query: 'con mèo' }), 'user-1');

        // Assert
        expect(vocabService.searchSemantic).toHaveBeenCalledWith('con mèo', 'user-1', 10, undefined);
        expect(result).toEqual([
            {
                id: 'vocab-1',
                textSource: 'hello',
                sourceLanguageCode: 'en',
                targetLanguageCode: 'th',
                textTargets: [{ textTarget: 'สวัสดี', grammar: 'noun' }],
            },
        ]);
    });

    it('returns the Thai and Vietnamese "hello" matches within the chat result limit', async () => {
        // Arrange
        const { registry } = buildRegistry([vocabEntry('vocab-th', 'th', 'สวัสดี'), vocabEntry('vocab-vi', 'vi', 'xin chào')]);
        const tool = getSearchTool(registry);

        // Act
        const result = await tool.execute(tool.schema.parse({ query: 'hello' }), 'user-1');

        // Assert
        expect((result as { targetLanguageCode: string }[]).map((hit) => hit.targetLanguageCode)).toEqual(['th', 'vi']);
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });

    it('keeps 10 matches within the chat result limit', async () => {
        // Arrange
        const { registry } = buildRegistry(tenRows());
        const tool = getSearchTool(registry);

        // Act
        const result = await tool.execute(tool.schema.parse({ query: 'hello', limit: 10 }), 'user-1');

        // Assert
        expect(result).toHaveLength(10);
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });

    it('passes the folder filter and limit to the search', async () => {
        // Arrange
        const { registry, vocabService } = buildRegistry();
        const tool = getSearchTool(registry);

        // Act
        await tool.execute(tool.schema.parse({ query: 'cat', languageFolderId: 'folder-1', limit: '5' }), 'user-1');

        // Assert
        expect(vocabService.searchSemantic).toHaveBeenCalledWith('cat', 'user-1', 5, 'folder-1');
    });

    it.each([
        ['an empty query', { query: '' }],
        ['a missing query', {}],
        ['a query over 200 characters', { query: 'a'.repeat(201) }],
        ['a limit over 10', { query: 'cat', limit: 11 }],
    ])('rejects %s', (_label, input) => {
        // Arrange
        const { registry } = buildRegistry();
        const tool = getSearchTool(registry);

        // Act
        const parsed = tool.schema.safeParse(input);

        // Assert
        expect(parsed.success).toBe(false);
    });
});

describe('McpToolRegistry list_vocab', () => {
    it('returns compact rows with the total count, within the chat result limit', async () => {
        // Arrange
        const vocabRepository = { findWithPagination: jest.fn().mockResolvedValue({ totalItems: 12, vocabs: tenRows() }) };
        const { registry } = buildRegistry(undefined, vocabRepository);
        const tool = getTool(registry, LIST_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({}), 'user-1');

        // Assert
        expect(vocabRepository.findWithPagination).toHaveBeenCalledWith({}, 'user-1', 0, 10);
        expect(result).toMatchObject({ totalItems: 12 });
        expect((result as { vocabs: unknown[] }).vocabs).toHaveLength(10);
        expect((result as { vocabs: unknown[] }).vocabs[0]).toEqual({
            id: 'vocab-0',
            textSource: 'hello',
            sourceLanguageCode: 'en',
            targetLanguageCode: 'th',
            textTargets: [{ textTarget: 'คำ 0', grammar: 'noun' }],
        });
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });

    it('passes the text, subject and folder filters to the query', async () => {
        // Arrange
        const vocabRepository = { findWithPagination: jest.fn().mockResolvedValue({ totalItems: 0, vocabs: [] }) };
        const { registry } = buildRegistry(undefined, vocabRepository);
        const tool = getTool(registry, LIST_TOOL);

        // Act
        await tool.execute(tool.schema.parse({ query: 'hello', subjectId: 'subject-1', languageFolderId: 'folder-1', limit: 5 }), 'user-1');

        // Assert
        expect(vocabRepository.findWithPagination).toHaveBeenCalledWith({ textSource: 'hello', subjectId: 'subject-1', languageFolderId: 'folder-1' }, 'user-1', 0, 5);
    });

    it('returns random picks as compact rows within the chat result limit', async () => {
        // Arrange
        const vocabRepository = { findRandom: jest.fn().mockResolvedValue(tenRows()) };
        const { registry } = buildRegistry(undefined, vocabRepository);
        const tool = getTool(registry, LIST_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({ random: true }), 'user-1');

        // Assert
        expect(vocabRepository.findRandom).toHaveBeenCalledWith(10, 'user-1', undefined);
        expect(result).toHaveLength(10);
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });

    it('rejects a limit over 10', () => {
        // Arrange
        const { registry } = buildRegistry();
        const tool = getTool(registry, LIST_TOOL);

        // Act
        const parsed = tool.schema.safeParse({ limit: 11 });

        // Assert
        expect(parsed.success).toBe(false);
    });
});

// ── Compact list tools ──────────────────────────────────────────────────────

const CREATED_AT = new Date('2026-12-01T08:00:00Z');
const WEAK_TOOL = 'get_weak_vocabs';
const DASHBOARD_TOOL = 'get_vocab_dashboard';
const SESSIONS_TOOL = 'get_trainer_sessions';
const NOTIFICATIONS_TOOL = 'get_notifications';
const WORD_TYPES_TOOL = 'get_word_types';
const RELATED_TOOL = 'get_related_words';
const FOLDERS_TOOL = 'get_my_folders';
const SUBJECTS_TOOL = 'get_subjects';
const LANGUAGES_TOOL = 'get_languages';

// A weak-vocab row shaped like VocabMasteryService.getTopProblematicVocabs output.
function weakEntry(index: number) {
    return {
        vocabId: `vocab-${index}`,
        vocab: vocabEntry(`vocab-${index}`, 'th', `คำ ${index}`),
        incorrectCount: 4,
        masteryScore: 1.5,
        correctCount: 1,
        errorRate: 0.8,
        healthStatus: 'critical',
    };
}

const DASHBOARD_SUMMARY = {
    totalVocabs: 120,
    totalCorrect: 340,
    totalIncorrect: 95,
    averageMastery: 3.2,
    lastPracticeAt: CREATED_AT,
    criticalCount: 8,
    warningCount: 14,
    fsrsDueToday: 0,
    fsrsMastered: 0,
    classicDueCount: 1,
    classicDueTrainer: { trainerId: 'trainer-1', questionType: 'MULTIPLE_CHOICE' },
    trends: { totalVocabsPercentDelta: 5, averageMasteryDelta: 0.3, accuracyPercentDelta: 2, needReviewDelta: -1 },
};
const DASHBOARD_SUBJECTS = ['Health', 'Travel', 'Work'].map((subjectName, index) => ({
    subjectId: `subject-${index}`,
    subjectName,
    averageMastery: 3.1,
    vocabCount: 40,
}));
const DASHBOARD_DISTRIBUTION = ['0', '1-2', '3-4', '5-6', '7-8', '9-10'].map((scoreRange) => ({ scoreRange, count: 20 }));

// A trainer row as findWithPagination returns it: 10 questions, 3 words, 10 results and the attempt summary.
function trainerRow(index: number) {
    return {
        id: `trainer-${index}`,
        name: 'Weekly review',
        status: 'PASSED',
        questionType: 'MULTIPLE_CHOICE',
        mode: 'CLASSIC',
        questionAnswers: Array.from({ length: 10 }, () => ({ content: 'c'.repeat(60), correctAnswer: 'a'.repeat(18), options: ['A', 'B', 'C', 'D'] })),
        vocabAssignments: Array.from({ length: 3 }, (_word, word) => ({
            id: `assignment-${index}-${word}`,
            vocabTrainerId: `trainer-${index}`,
            vocabId: `vocab-${word}`,
            createdAt: CREATED_AT,
        })),
        results: Array.from({ length: 10 }, (_result, result) => ({
            id: `result-${index}-${result}`,
            vocabTrainerId: `trainer-${index}`,
            userSelected: 'x'.repeat(18),
            createdAt: CREATED_AT,
        })),
        attempt: { submittedAt: CREATED_AT, gradingStatus: 'graded', regradeCount: 0 },
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
        userId: 'user-1',
    };
}

// A notification as NotificationService returns it: reminder data and the caller's recipient row with user details.
function notificationDto(index: number, isRead = false) {
    return {
        id: `notification-${index}`,
        type: 'REMINDER',
        data: { trainerId: 'trainer-1', trainerName: 'Weekly review', message: `Time to review "Weekly review" (${index})` },
        createdAt: new Date(Date.UTC(2026, 11, index + 1)),
        recipients: [
            {
                id: `recipient-${index}`,
                notificationId: `notification-${index}`,
                userId: 'user-1',
                isRead,
                isDeleted: false,
                createdAt: CREATED_AT,
                updatedAt: CREATED_AT,
                user: { id: 'user-1', email: 'user@example.com', firstName: 'Test', lastName: 'User' },
            },
        ],
    };
}

// A related-word row as VocabRelatedWordRepository returns it: the linked vocab carries its owner's user id.
function relatedRow(index: number) {
    return {
        id: `related-${index}`,
        vocabId: 'vocab-1',
        linkedVocabId: `linked-${index}`,
        freeText: null,
        isSynonym: index % 2 === 0,
        isAntonym: false,
        isRelated: index % 2 === 1,
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
        linkedVocab: { id: `linked-${index}`, textSource: `word ${index}`, userId: 'other-user-secret', languageFolderId: 'folder-9' },
    };
}

// Reads the seed file the app ships with, so the word type test uses the real names and descriptions.
function seedWordTypes(): { name: string; description: string }[] {
    const seedPath = path.join(__dirname, '..', '..', '..', '..', 'prisma', 'data', 'wordTypes.json');
    return JSON.parse(fs.readFileSync(seedPath, 'utf-8')) as { name: string; description: string }[];
}

describe('McpToolRegistry get_weak_vocabs', () => {
    it('returns compact items without explanations, within the chat result limit', async () => {
        // Arrange
        const vocabMasteryService = { getTopProblematicVocabs: jest.fn().mockResolvedValue([0, 1, 2, 3, 4].map((index) => weakEntry(index))) };
        const registry = registryWith({ vocabMasteryService });
        const tool = getTool(registry, WEAK_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({}), 'user-1');

        // Assert
        expect(vocabMasteryService.getTopProblematicVocabs).toHaveBeenCalledWith('user-1', 'all', 5, 1);
        expect(result).toHaveLength(5);
        expect((result as unknown[])[0]).toEqual({
            vocabId: 'vocab-0',
            textSource: 'hello',
            sourceLanguageCode: 'en',
            targetLanguageCode: 'th',
            textTargets: [{ textTarget: 'คำ 0', grammar: 'noun' }],
            masteryScore: 1.5,
            healthStatus: 'critical',
        });
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });

    it('fits the maximum of 8 items within the chat result limit', async () => {
        // Arrange
        const vocabMasteryService = { getTopProblematicVocabs: jest.fn().mockResolvedValue(Array.from({ length: 8 }, (_item, index) => weakEntry(index))) };
        const registry = registryWith({ vocabMasteryService });
        const tool = getTool(registry, WEAK_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({ limit: 8 }), 'user-1');

        // Assert
        expect(vocabMasteryService.getTopProblematicVocabs).toHaveBeenCalledWith('user-1', 'all', 8, 1);
        expect(result).toHaveLength(8);
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });

    it('defaults to 5 items per page and caps the limit at 8', () => {
        // Arrange
        const registry = registryWith({});
        const tool = getTool(registry, WEAK_TOOL);

        // Act
        const defaults = tool.schema.parse({}) as { limit: number };

        // Assert
        expect(defaults.limit).toBe(5);
        expect(tool.schema.safeParse({ limit: 9 }).success).toBe(false);
    });
});

describe('McpToolRegistry get_vocab_dashboard', () => {
    it('shows only the top 3 problematic items in compact form and keeps the other sections', async () => {
        // Arrange
        const dashboard = {
            summary: DASHBOARD_SUMMARY,
            subjects: DASHBOARD_SUBJECTS,
            problematic: Array.from({ length: 10 }, (_item, index) => weakEntry(index)),
            distribution: DASHBOARD_DISTRIBUTION,
        };
        const vocabMasteryService = { getDashboard: jest.fn().mockResolvedValue(dashboard) };
        const registry = registryWith({ vocabMasteryService });
        const tool = getTool(registry, DASHBOARD_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({}), 'user-1');

        // Assert
        const shown = result as { summary: unknown; subjects: unknown; problematic: unknown[]; distribution: unknown };
        expect(shown.summary).toEqual(DASHBOARD_SUMMARY);
        expect(shown.subjects).toEqual(DASHBOARD_SUBJECTS);
        expect(shown.distribution).toEqual(DASHBOARD_DISTRIBUTION);
        expect(shown.problematic).toHaveLength(3);
        expect(shown.problematic[0]).toMatchObject({ vocabId: 'vocab-0', healthStatus: 'critical' });
        expect(shown.problematic[0]).not.toHaveProperty('vocab');
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });

    it('caps subjects at 5 and reports the full subject count', async () => {
        // Arrange
        const manySubjects = Array.from({ length: 8 }, (_item, index) => ({
            subjectId: `subject-${index}`,
            subjectName: `Subject ${index}`,
            averageMastery: 3.1,
            vocabCount: 40,
        }));
        const dashboard = {
            summary: DASHBOARD_SUMMARY,
            subjects: manySubjects,
            problematic: Array.from({ length: 10 }, (_item, index) => weakEntry(index)),
            distribution: DASHBOARD_DISTRIBUTION,
        };
        const vocabMasteryService = { getDashboard: jest.fn().mockResolvedValue(dashboard) };
        const registry = registryWith({ vocabMasteryService });
        const tool = getTool(registry, DASHBOARD_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({}), 'user-1');

        // Assert
        const shown = result as { subjects: unknown[]; totalSubjects: number };
        expect(shown.subjects).toHaveLength(5);
        expect(shown.subjects[0]).toEqual(manySubjects[0]);
        expect(shown.totalSubjects).toBe(8);
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });
});

describe('McpToolRegistry get_trainer_sessions', () => {
    it('returns compact sessions with word and question counts, without the questions', async () => {
        // Arrange
        const vocabTrainerRepository = { findWithPagination: jest.fn().mockResolvedValue({ totalItems: 12, trainers: [trainerRow(0), trainerRow(1)] }) };
        const registry = registryWith({ vocabTrainerRepository });
        const tool = getTool(registry, SESSIONS_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({}), 'user-1');

        // Assert
        expect(vocabTrainerRepository.findWithPagination).toHaveBeenCalledWith({}, 'user-1', 0, 5, { createdAt: 'desc' });
        expect(result).toMatchObject({ totalItems: 12 });
        expect((result as { sessions: unknown[] }).sessions[0]).toEqual({
            id: 'trainer-0',
            name: 'Weekly review',
            status: 'PASSED',
            questionType: 'MULTIPLE_CHOICE',
            wordCount: 3,
            questionCount: 10,
            submittedAt: CREATED_AT,
        });
        expect(JSON.stringify(result)).not.toContain('c'.repeat(60));
    });

    it('fits the maximum of 8 sessions within the chat result limit', async () => {
        // Arrange
        const trainers = Array.from({ length: 8 }, (_item, index) => trainerRow(index));
        const vocabTrainerRepository = { findWithPagination: jest.fn().mockResolvedValue({ totalItems: 8, trainers }) };
        const registry = registryWith({ vocabTrainerRepository });
        const tool = getTool(registry, SESSIONS_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({ limit: 8 }), 'user-1');

        // Assert
        expect((result as { sessions: unknown[] }).sessions).toHaveLength(8);
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });

    it('defaults to 5 sessions and caps the limit at 8', () => {
        // Arrange
        const registry = registryWith({});
        const tool = getTool(registry, SESSIONS_TOOL);

        // Act
        const defaults = tool.schema.parse({}) as { limit: number };

        // Assert
        expect(defaults.limit).toBe(5);
        expect(tool.schema.safeParse({ limit: 9 }).success).toBe(false);
    });
});

describe('McpToolRegistry get_notifications', () => {
    it('returns the newest unread notifications as compact items, without recipient details', async () => {
        // Arrange
        const items = [6, 5, 4, 3, 2, 1, 0].map((index) => notificationDto(index));
        const notificationService = { findUnreadByUser: jest.fn().mockResolvedValue({ items, statusCode: 200 }) };
        const registry = registryWith({ notificationService });
        const tool = getTool(registry, NOTIFICATIONS_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({}), 'user-1');

        // Assert
        expect(notificationService.findUnreadByUser).toHaveBeenCalledWith('user-1');
        expect(result).toMatchObject({ totalItems: 7 });
        const notifications = (result as { notifications: unknown[] }).notifications;
        expect(notifications).toHaveLength(5);
        expect(notifications[0]).toEqual({
            id: 'notification-6',
            type: 'REMINDER',
            message: 'Time to review "Weekly review" (6)',
            createdAt: new Date(Date.UTC(2026, 11, 7)),
            isRead: false,
        });
        expect(JSON.stringify(result)).not.toContain('user@example.com');
    });

    it('fits the maximum of 8 notifications within the chat result limit', async () => {
        // Arrange
        const items = Array.from({ length: 8 }, (_item, index) => notificationDto(index));
        const notificationService = { findUnreadByUser: jest.fn().mockResolvedValue({ items, statusCode: 200 }) };
        const registry = registryWith({ notificationService });
        const tool = getTool(registry, NOTIFICATIONS_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({ limit: 8 }), 'user-1');

        // Assert
        expect((result as { notifications: unknown[] }).notifications).toHaveLength(8);
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });

    it('reads the read state from the recipient when listing all notifications', async () => {
        // Arrange
        const notificationService = { findByUser: jest.fn().mockResolvedValue({ items: [notificationDto(0, true)], statusCode: 200 }) };
        const registry = registryWith({ notificationService });
        const tool = getTool(registry, NOTIFICATIONS_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({ unreadOnly: false }), 'user-1');

        // Assert
        expect(notificationService.findByUser).toHaveBeenCalledWith('user-1');
        expect((result as { notifications: unknown[] }).notifications[0]).toMatchObject({ isRead: true });
    });

    it('defaults to 5 notifications and caps the limit at 8', () => {
        // Arrange
        const registry = registryWith({});
        const tool = getTool(registry, NOTIFICATIONS_TOOL);

        // Act
        const defaults = tool.schema.parse({}) as { limit: number };

        // Assert
        expect(defaults.limit).toBe(5);
        expect(tool.schema.safeParse({ limit: 9 }).success).toBe(false);
    });
});

describe('McpToolRegistry get_word_types', () => {
    it('returns only the name and description of each word type, within the chat result limit', async () => {
        // Arrange
        const items = seedWordTypes().map((wordType, index) => ({ id: `wordtype-${index}`, ...wordType, createdAt: CREATED_AT, updatedAt: CREATED_AT }));
        const wordTypeService = { find: jest.fn().mockResolvedValue({ items, statusCode: 200 }) };
        const registry = registryWith({ wordTypeService });
        const tool = getTool(registry, WORD_TYPES_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({}), 'user-1');

        // Assert
        expect(result).toHaveLength(10);
        expect(Object.keys((result as object[])[0]).sort()).toEqual(['description', 'name']);
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });
});

describe('McpToolRegistry get_related_words', () => {
    it('returns up to 10 compact related words with the total, without linked user data', async () => {
        // Arrange
        const vocabRepository = { findById: jest.fn().mockResolvedValue({ id: 'vocab-1', userId: 'user-1' }) };
        const vocabRelatedWordRepository = { findByVocabId: jest.fn().mockResolvedValue(Array.from({ length: 12 }, (_item, index) => relatedRow(index))) };
        const registry = registryWith({ vocabRepository, vocabRelatedWordRepository });
        const tool = getTool(registry, RELATED_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({ vocabId: 'vocab-1' }), 'user-1');

        // Assert
        expect(vocabRelatedWordRepository.findByVocabId).toHaveBeenCalledWith('vocab-1');
        expect(result).toMatchObject({ totalItems: 12 });
        const related = (result as { related: unknown[] }).related;
        expect(related).toHaveLength(10);
        expect(related[0]).toEqual({ relation: 'synonym', linkedVocabId: 'linked-0', text: 'word 0' });
        expect(JSON.stringify(result)).not.toContain('other-user-secret');
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(CHAT_TOOL_RESULT_LIMIT);
    });

    it('uses the free text for a word that is not linked to a vocab', async () => {
        // Arrange
        const freeRow = { ...relatedRow(1), linkedVocabId: null, linkedVocab: null, freeText: 'my own note' };
        const vocabRepository = { findById: jest.fn().mockResolvedValue({ id: 'vocab-1', userId: 'user-1' }) };
        const vocabRelatedWordRepository = { findByVocabId: jest.fn().mockResolvedValue([freeRow]) };
        const registry = registryWith({ vocabRepository, vocabRelatedWordRepository });
        const tool = getTool(registry, RELATED_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({ vocabId: 'vocab-1' }), 'user-1');

        // Assert
        expect((result as { related: unknown[] }).related).toEqual([{ relation: 'related', linkedVocabId: null, text: 'my own note' }]);
    });

    it('returns no related words for a vocab the caller does not own', async () => {
        // Arrange
        const vocabRepository = { findById: jest.fn().mockResolvedValue(null) };
        const vocabRelatedWordRepository = { findByVocabId: jest.fn().mockResolvedValue([relatedRow(0)]) };
        const registry = registryWith({ vocabRepository, vocabRelatedWordRepository });
        const tool = getTool(registry, RELATED_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({ vocabId: 'vocab-1' }), 'user-2');

        // Assert
        expect(vocabRepository.findById).toHaveBeenCalledWith('vocab-1', 'user-2');
        expect(vocabRelatedWordRepository.findByVocabId).not.toHaveBeenCalled();
        expect(result).toEqual({ totalItems: 0, related: [] });
    });
});

describe('McpToolRegistry create tools use the caller role', () => {
    const VOCAB_PARAMS = { textSource: 'hello', sourceLanguageCode: 'en', targetLanguageCode: 'th', languageFolderId: 'folder-1', textTarget: 'สวัสดี' };

    it('creates the vocab with the caller role, so the plan limit applies', async () => {
        // Arrange
        const vocabService = { create: jest.fn().mockResolvedValue({ id: 'vocab-new' }) };
        const userRepository = { findById: jest.fn().mockResolvedValue({ id: 'user-1', role: UserRole.MEMBER }) };
        const registry = registryWith({ vocabService, userRepository });
        const tool = getTool(registry, 'create_vocab');

        // Act
        await tool.execute(tool.schema.parse(VOCAB_PARAMS), 'user-1');

        // Assert
        expect(userRepository.findById).toHaveBeenCalledWith('user-1');
        expect(vocabService.create).toHaveBeenCalledWith(expect.objectContaining({ textSource: 'hello', languageFolderId: 'folder-1' }), 'user-1', UserRole.MEMBER);
    });

    it('creates nothing when the caller is not found', async () => {
        // Arrange
        const vocabService = { create: jest.fn() };
        const userRepository = { findById: jest.fn().mockResolvedValue(null) };
        const registry = registryWith({ vocabService, userRepository });
        const tool = getTool(registry, 'create_vocab');

        // Act
        const run = tool.execute(tool.schema.parse(VOCAB_PARAMS), 'user-1');

        // Assert
        await expect(run).rejects.toThrow('User not found');
        expect(vocabService.create).not.toHaveBeenCalled();
    });

    it('creates the subject with the caller role, so the plan limit applies', async () => {
        // Arrange
        const subjectService = { create: jest.fn().mockResolvedValue({ id: 'subject-new' }) };
        const userRepository = { findById: jest.fn().mockResolvedValue({ id: 'user-1', role: UserRole.MEMBER }) };
        const registry = registryWith({ subjectService, userRepository });
        const tool = getTool(registry, 'create_subject');

        // Act
        await tool.execute(tool.schema.parse({ name: 'IT' }), 'user-1');

        // Assert
        expect(subjectService.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'IT' }), 'user-1', UserRole.MEMBER);
    });
});

describe('McpToolRegistry folder, subject and language lists', () => {
    it('returns compact folders with language codes, vocab count and mastery', async () => {
        // Arrange
        const languageFolderRepository = {
            findWithStatsByUserId: jest.fn().mockResolvedValue([
                {
                    id: 'folder-1',
                    name: 'Travel',
                    folderColor: '#3b82f6',
                    createdAt: CREATED_AT,
                    updatedAt: CREATED_AT,
                    userId: 'user-1',
                    sourceLanguageCode: 'en',
                    targetLanguageCode: 'vi',
                    sourceLanguageName: 'English',
                    targetLanguageName: 'Vietnamese',
                    vocabCount: 40,
                    averageMastery: 3.2,
                },
            ]),
        };
        const registry = registryWith({ languageFolderRepository });
        const tool = getTool(registry, FOLDERS_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({}), 'user-1');

        // Assert
        expect(result).toEqual([{ id: 'folder-1', name: 'Travel', sourceLanguageCode: 'en', targetLanguageCode: 'vi', vocabCount: 40, averageMastery: 3.2 }]);
    });

    it('returns compact subjects with id and name', async () => {
        // Arrange
        const subjectRepository = {
            findByUserId: jest.fn().mockResolvedValue([{ id: 'subject-1', name: 'Health', order: 0, createdAt: CREATED_AT, updatedAt: CREATED_AT, userId: 'user-1' }]),
        };
        const registry = registryWith({ subjectRepository });
        const tool = getTool(registry, SUBJECTS_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({}), 'user-1');

        // Assert
        expect(result).toEqual([{ id: 'subject-1', name: 'Health' }]);
    });

    it('returns compact languages with code and name', async () => {
        // Arrange
        const languageRepository = {
            findAll: jest.fn().mockResolvedValue([{ id: 'language-1', code: 'vi', name: 'Vietnamese', createdAt: CREATED_AT, updatedAt: CREATED_AT }]),
        };
        const registry = registryWith({ languageRepository });
        const tool = getTool(registry, LANGUAGES_TOOL);

        // Act
        const result = await tool.execute(tool.schema.parse({}), 'user-1');

        // Assert
        expect(result).toEqual([{ code: 'vi', name: 'Vietnamese' }]);
    });
});
