import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { uuid } from '../common/schemas';
import type { AuthUser } from '../database/models';
import { OrganisationsService } from './organisations.service';
import {
  createOrganisation,
  member,
  memberUpdate,
  orgPage,
  updateOrganisation,
} from './organisations.schemas';

@ApiTags('Organisations and team')
@ApiBearerAuth()
@Can.Anyone()
@Controller('organisations')
export class OrganisationsController {
  constructor(private readonly organisations: OrganisationsService) {}
  @Get() list(@CurrentUser() user: AuthUser) {
    return this.organisations.list(user.id);
  }
  @Post() create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createOrganisation })
    body: z.infer<typeof createOrganisation>,
  ) {
    return this.organisations.create(user.id, body);
  }
  @Patch(':id') update(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: updateOrganisation })
    body: z.infer<typeof updateOrganisation>,
  ) {
    return this.organisations.update(user.id, id, body);
  }
  @Get(':id/members') members(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
    @Query({ schema: orgPage }) query: z.infer<typeof orgPage>,
  ) {
    return this.organisations.members(user.id, id, query);
  }
  @Post(':id/members') addMember(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: member }) body: z.infer<typeof member>,
  ) {
    return this.organisations.addMember(user.id, id, body);
  }
  @Patch(':id/members/:userId') changeMember(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
    @Param('userId', { schema: uuid }) target: string,
    @Body({ schema: memberUpdate }) body: z.infer<typeof memberUpdate>,
  ) {
    return this.organisations.changeMember(user.id, id, target, body);
  }
  @Delete(':id/members/:userId') removeMember(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
    @Param('userId', { schema: uuid }) target: string,
  ) {
    return this.organisations.changeMember(user.id, id, target, null);
  }
  @Get(':id/audit') audit(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: uuid }) id: string,
    @Query({ schema: orgPage }) query: z.infer<typeof orgPage>,
  ) {
    return this.organisations.auditLog(user.id, id, query);
  }
}
