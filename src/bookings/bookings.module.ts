import { Module } from '@nestjs/common';
import { OrganisationsModule } from '../organisations/organisations.module';
import { ResourcesModule } from '../resources/resources.module';
import { SchedulingModule } from '../scheduling/scheduling.module';
import { NotificationsModule } from '../notifications/notifications.module';
import {
  BookingsController,
  CalendarController,
  GuestBookingsController,
} from './bookings.controller';
import { BookingsService } from './bookings.service';
@Module({
  imports: [
    OrganisationsModule,
    ResourcesModule,
    SchedulingModule,
    NotificationsModule,
  ],
  controllers: [
    BookingsController,
    GuestBookingsController,
    CalendarController,
  ],
  providers: [BookingsService],
})
export class BookingsModule {}
