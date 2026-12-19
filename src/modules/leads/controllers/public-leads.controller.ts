import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { ExternalLeadCaptureDto } from '../dto/create-lead.dto';
import { LeadsService } from '../services/leads.service';

@Controller('public/leads')
export class PublicLeadsController {
  constructor(private readonly leadsService: LeadsService) {}

  /**
   * Public Website / Social Media inquiry capture endpoint.
   * Rate-limited and tenant-validated; retains submissions with malformed
   * or missing contact info flagged as `needsContactInfo: true`.
   */
  @Post('capture')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @HttpCode(HttpStatus.CREATED)
  async captureExternalLead(
    @Body() dto: ExternalLeadCaptureDto,
    @Headers('x-lead-webhook-secret') webhookSecret: string | undefined,
    @Req() req: Request,
  ) {
    const ip = req.ip || req.socket?.remoteAddress;
    return this.leadsService.captureExternalLead(dto, webhookSecret, ip);
  }
}
