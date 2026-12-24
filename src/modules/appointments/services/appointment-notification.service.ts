import { Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';

export type AppointmentNotificationEvent =
  | 'APPOINTMENT_BOOKED'
  | 'APPOINTMENT_CONFIRMED'
  | 'APPOINTMENT_REMINDER'
  | 'APPOINTMENT_CHECKED_IN'
  | 'APPOINTMENT_RESCHEDULED'
  | 'APPOINTMENT_CANCELLED'
  | 'APPOINTMENT_NO_SHOW'
  | 'RESOURCE_REASSIGNMENT_REQUIRED';

export interface AppointmentNotificationPayload {
  organizationId: string;
  branchId: string;
  appointmentId: string;
  appointmentCode: string;
  eventType: AppointmentNotificationEvent;
  recipientEmail?: string | null;
  recipientName?: string | null;
  subject: string;
  message: string;
  metadata?: Record<string, unknown>;
}

/**
 * Clean integration boundary for Module 40 (Notifications).
 * Dispatches structured domain events for future BullMQ/WebSocket consumption
 * and sends transactional emails via SMTP only when SMTP environment variables are configured.
 */
@Injectable()
export class AppointmentNotificationService {
  private readonly logger = new Logger(AppointmentNotificationService.name);
  private transporter: nodemailer.Transporter | null = null;

  private getTransporter(): nodemailer.Transporter | null {
    if (this.transporter) return this.transporter;
    const host = process.env.SMTP_HOST;
    const port = Number(process.env.SMTP_PORT || 587);
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    if (!host || !user || !pass) {
      return null;
    }
    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    });
    return this.transporter;
  }

  async dispatch(payload: AppointmentNotificationPayload): Promise<void> {
    this.logger.log(
      `[APPOINTMENT NOTIFICATION] ${payload.eventType} | Org=${payload.organizationId} | Branch=${payload.branchId} | Code=${payload.appointmentCode} | ${payload.message}`,
    );

    if (payload.recipientEmail) {
      const transporter = this.getTransporter();
      if (transporter) {
        try {
          await transporter.sendMail({
            from: process.env.SMTP_FROM || process.env.SMTP_USER,
            to: payload.recipientEmail,
            subject: payload.subject,
            text: payload.message,
          });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `SMTP dispatch skipped/failed for ${payload.appointmentCode}: ${msg}`,
          );
        }
      }
    }
  }
}
