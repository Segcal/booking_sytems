import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { uuid, pageSchema } from '../common/schemas';
import type { AuthUser } from '../database/models';
import { NotificationQueries } from './notification.queries';

const preferences = z.strictObject({ reminders: z.boolean() });
@ApiTags('Notifications')
@ApiBearerAuth()
@Can.Anyone()
@Controller()
export class NotificationsController {
  constructor(private readonly queries: NotificationQueries) {}
  @Get('notifications')
  own(
    @CurrentUser() user: AuthUser,
    @Query({ schema: pageSchema }) query: z.infer<typeof pageSchema>,
  ) {
    return this.queries.list(user.id, query);
  }
  @Get('notifications/preferences')
  preferences(@CurrentUser() user: AuthUser) {
    return this.queries.preferences(user.id);
  }
  @Patch('notifications/preferences')
  update(
    @CurrentUser() user: AuthUser,
    @Body({ schema: preferences }) body: z.infer<typeof preferences>,
  ) {
    return this.queries.updatePreferences(user.id, body.reminders);
  }
  @Get('organisations/:organisationId/notifications')
  org(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Query({ schema: pageSchema }) query: z.infer<typeof pageSchema>,
  ) {
    return this.queries.list(user.id, query, org);
  }
}
