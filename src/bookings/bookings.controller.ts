import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Authenticate, CurrentUser, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { uuid } from '../common/schemas';
import type { AuthUser } from '../database/models';
import { BookingsService } from './bookings.service';
import {
  bookingQuery,
  calendarQuery,
  cancelBooking,
  confirmHold,
  createBooking,
  rescheduleBooking,
  transitionBooking,
} from './bookings.schemas';

@ApiTags('Bookings')
@ApiBearerAuth()
@Can.Anyone()
@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}
  @Post()
  @Authenticate({ optional: true })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  create(
    @CurrentUser() user: AuthUser | null,
    @Body({ schema: createBooking }) body: z.infer<typeof createBooking>,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.bookings.create(body, key, user);
  }
  @Post('holds')
  @Authenticate({ optional: true })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  hold(
    @CurrentUser() user: AuthUser | null,
    @Body({ schema: createBooking }) body: z.infer<typeof createBooking>,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.bookings.create(body, key, user, true);
  }
  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query({ schema: bookingQuery }) query: z.infer<typeof bookingQuery>,
  ) {
    return this.bookings.list(user, query);
  }
  @Get(':id')
  detail(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
  ) {
    return this.bookings.detail(id, user);
  }
  @Patch(':id/reschedule')
  reschedule(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: rescheduleBooking })
    body: z.infer<typeof rescheduleBooking>,
  ) {
    return this.bookings.mutate(id, body.version, 'reschedule', user, body);
  }
  @Patch(':id/cancel')
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: cancelBooking }) body: z.infer<typeof cancelBooking>,
  ) {
    return this.bookings.mutate(id, body.version, 'cancel', user, body);
  }
  @Post(':id/confirm')
  @HttpCode(200)
  confirm(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: confirmHold }) body: z.infer<typeof confirmHold>,
  ) {
    return this.bookings.mutate(id, body.version, 'confirm-hold', user);
  }
  @Patch(':id/status')
  status(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: transitionBooking })
    body: z.infer<typeof transitionBooking>,
  ) {
    return this.bookings.mutate(id, body.version, 'status', user, body);
  }
}

@ApiTags('Guest booking management')
@Public()
@ApiHeader({ name: 'X-Booking-Token', required: true })
@Controller('public/bookings')
export class GuestBookingsController {
  constructor(private readonly bookings: BookingsService) {}
  @Get(':id')
  detail(
    @Param('id', { schema: uuid }) id: string,
    @Headers('x-booking-token') token: string | undefined,
  ) {
    return this.bookings.detail(id, null, token);
  }
  @Patch(':id/cancel')
  cancel(
    @Param('id', { schema: uuid }) id: string,
    @Headers('x-booking-token') token: string | undefined,
    @Body({ schema: cancelBooking }) body: z.infer<typeof cancelBooking>,
  ) {
    return this.bookings.mutate(id, body.version, 'cancel', null, body, token);
  }
  @Patch(':id/reschedule')
  reschedule(
    @Param('id', { schema: uuid }) id: string,
    @Headers('x-booking-token') token: string | undefined,
    @Body({ schema: rescheduleBooking })
    body: z.infer<typeof rescheduleBooking>,
  ) {
    return this.bookings.mutate(
      id,
      body.version,
      'reschedule',
      null,
      body,
      token,
    );
  }
  @Post(':id/confirm')
  @HttpCode(200)
  confirm(
    @Param('id', { schema: uuid }) id: string,
    @Headers('x-booking-token') token: string | undefined,
    @Body({ schema: confirmHold }) body: z.infer<typeof confirmHold>,
  ) {
    return this.bookings.mutate(
      id,
      body.version,
      'confirm-hold',
      null,
      {},
      token,
    );
  }
}

@ApiTags('Calendar')
@ApiBearerAuth()
@Can.Anyone()
@Controller('calendar')
export class CalendarController {
  constructor(private readonly bookings: BookingsService) {}
  @Get()
  calendar(
    @CurrentUser() user: AuthUser,
    @Query({ schema: calendarQuery }) query: z.infer<typeof calendarQuery>,
  ) {
    return this.bookings.calendar(user, query);
  }
}
