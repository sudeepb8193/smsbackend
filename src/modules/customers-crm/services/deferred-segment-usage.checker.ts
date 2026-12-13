import { Injectable } from '@nestjs/common';
import { ISegmentUsageChecker } from '../../../common/contracts/customer-crm-ingestion.contract';

/**
 * Deferred segment usage checker until Module 41 (Marketing Campaigns) is implemented.
 */
@Injectable()
export class DeferredSegmentUsageChecker implements ISegmentUsageChecker {
  async isSegmentUsedByActiveCampaign(
    _organizationId: string,
    _segmentId: string,
  ): Promise<boolean> {
    return false;
  }
}
