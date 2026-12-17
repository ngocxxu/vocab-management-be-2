import { externalBreakerOptions } from '@/shared/utils/circuit-breaker.util';
import { Injectable } from '@nestjs/common';
import * as admin from 'firebase-admin';
import CircuitBreaker from 'opossum';
import { FirebaseService, NotificationOptions, NotificationPayload } from './firebase.service';

/** FCM calls, including multicast sends, get a little more time than the mail calls. */
const FCM_CALL_TIMEOUT_MS = 15_000;

@Injectable()
export class FirebaseProvider {
    private readonly breaker = new CircuitBreaker(async (call: () => Promise<unknown>) => call(), externalBreakerOptions(FCM_CALL_TIMEOUT_MS));

    public constructor(private readonly firebase: FirebaseService) {}

    public async sendToDevice(token: string, payload: NotificationPayload, options?: NotificationOptions): Promise<admin.messaging.SendResponse> {
        return this.guarded(async () => this.firebase.sendToDevice(token, payload, options));
    }

    public async sendToMultipleDevices(tokens: string[], payload: NotificationPayload, options?: NotificationOptions): Promise<admin.messaging.BatchResponse> {
        return this.guarded(async () => this.firebase.sendToMultipleDevices(tokens, payload, options));
    }

    public async sendToTopic(topic: string, payload: NotificationPayload, options?: NotificationOptions): Promise<admin.messaging.SendResponse> {
        return this.guarded(async () => this.firebase.sendToTopic(topic, payload, options));
    }

    public async subscribeToTopic(tokens: string[], topic: string): Promise<admin.messaging.MessagingTopicManagementResponse> {
        return this.guarded(async () => this.firebase.subscribeToTopic(tokens, topic));
    }

    public async unsubscribeFromTopic(tokens: string[], topic: string): Promise<admin.messaging.MessagingTopicManagementResponse> {
        return this.guarded(async () => this.firebase.unsubscribeFromTopic(tokens, topic));
    }

    private async guarded<T>(call: () => Promise<T>): Promise<T> {
        return this.breaker.fire(call) as Promise<T>;
    }
}
