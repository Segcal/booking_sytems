import {
  Module,
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  HttpCode,
} from '@nestjs/common';
import { Can, Policy } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { uuid, pageSchema } from '../common/schemas';
import type { AuthUser } from '../database/models';
import { AdminService } from './admin.service';

@Policy()
class PlatformPolicy {
  administer(user: AuthUser | null) {
    return user?.platformAdmin === true;
  }
}
const supportGrant = z.strictObject({
  organisationId: uuid,
  reason: z.string().trim().min(10).max(500),
});
const accountStatus = z.strictObject({
  active: z.boolean(),
  reason: z.string().trim().min(10).max(500),
});

@ApiTags('Platform administration')
@ApiBearerAuth()
@Can(PlatformPolicy, 'administer')
@Controller('admin')
class AdminController {
  constructor(private readonly admin: AdminService) {}
  @Get('users') users(
    @Query({ schema: pageSchema }) query: z.infer<typeof pageSchema>,
  ) {
    return this.admin.users(query);
  }
  @Get('organisations') organisations(
    @Query({ schema: pageSchema }) query: z.infer<typeof pageSchema>,
  ) {
    return this.admin.organisations(query);
  }
  @Get('audit') audit(
    @Query({ schema: pageSchema }) query: z.infer<typeof pageSchema>,
  ) {
    return this.admin.audit(query);
  }
  @Post('support-access')
  @HttpCode(200)
  support(
    @CurrentUser() user: AuthUser,
    @Body({ schema: supportGrant }) body: z.infer<typeof supportGrant>,
  ) {
    return this.admin.grant(user.id, body.organisationId, body.reason);
  }
  @Patch('users/:id')
  status(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: accountStatus }) body: z.infer<typeof accountStatus>,
  ) {
    return this.admin.status(user.id, id, body.active, body.reason);
  }
}
@Module({
  controllers: [AdminController],
  providers: [PlatformPolicy, AdminService],
})
export class AdminModule {}
