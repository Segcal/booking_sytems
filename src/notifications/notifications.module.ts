import { Module } from '@nestjs/common';
import { OrganisationsModule } from '../organisations/organisations.module';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { NotificationQueries } from './notification.queries';
@Module({
  imports: [OrganisationsModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, NotificationQueries],
  exports: [NotificationsService],
})
export class NotificationsModule {}
