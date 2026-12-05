import { Module, Controller, Get, Param, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { uuid } from '../common/schemas';
import type { AuthUser } from '../database/models';
import { OrganisationsModule } from '../organisations/organisations.module';
import { SchedulingModule } from '../scheduling/scheduling.module';
import { reportQuery, ReportsService } from './reports.service';

@ApiTags('Reports')
@ApiBearerAuth()
@Can.Anyone()
@Controller('organisations/:organisationId/reports')
class ReportsController {
  constructor(private readonly reports: ReportsService) {}
  @Get('bookings')
  bookings(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Query({ schema: reportQuery }) query: z.infer<typeof reportQuery>,
  ) {
    return this.reports.bookings(user.id, org, query);
  }
}
@Module({
  imports: [OrganisationsModule, SchedulingModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
