import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { uuid } from '../common/schemas';
import type { AuthUser } from '../database/models';
import { ResourcesService } from './resources.service';
import {
  assignment,
  availabilityQuery,
  block,
  createResource,
  exception,
  resourceQuery,
  rules,
  updateResource,
} from './resources.schemas';

@ApiTags('Resources and availability')
@ApiBearerAuth()
@Can.Anyone()
@Controller('organisations/:organisationId/resources')
export class ResourcesController {
  constructor(private readonly resources: ResourcesService) {}
  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Query({ schema: resourceQuery }) query: z.infer<typeof resourceQuery>,
  ) {
    return this.resources.list(user.id, org, query);
  }
  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Body({ schema: createResource }) body: z.infer<typeof createResource>,
  ) {
    return this.resources.create(user.id, org, body);
  }
  @Get(':id')
  detail(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Param('id', { schema: uuid }) id: string,
  ) {
    return this.resources.detail(user.id, org, id);
  }
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: updateResource }) body: z.infer<typeof updateResource>,
  ) {
    return this.resources.update(user.id, org, id, body);
  }
  @Get(':id/availability')
  availability(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Param('id', { schema: uuid }) id: string,
    @Query({ schema: availabilityQuery })
    query: z.infer<typeof availabilityQuery>,
  ) {
    return this.resources.availability(id, query, user.id, org);
  }
  @Get(':id/schedule')
  schedule(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Param('id', { schema: uuid }) id: string,
  ) {
    return this.resources.schedule(user.id, org, id);
  }
  @Put(':id/availability/rules')
  rules(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: rules }) body: z.infer<typeof rules>,
  ) {
    return this.resources.replaceRules(user.id, org, id, body);
  }
  @Post(':id/availability/exceptions')
  exception(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: exception }) body: z.infer<typeof exception>,
  ) {
    return this.resources.exception(user.id, org, id, body);
  }
  @Delete(':id/availability/exceptions/:itemId')
  @HttpCode(204)
  removeException(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Param('id', { schema: uuid }) id: string,
    @Param('itemId', { schema: uuid }) itemId: string,
  ) {
    return this.resources.removeScheduleItem(
      user.id,
      org,
      id,
      itemId,
      'exception',
    );
  }
  @Post(':id/availability/blocks')
  block(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: block }) body: z.infer<typeof block>,
  ) {
    return this.resources.block(user.id, org, id, body);
  }
  @Delete(':id/availability/blocks/:itemId')
  @HttpCode(204)
  removeBlock(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Param('id', { schema: uuid }) id: string,
    @Param('itemId', { schema: uuid }) itemId: string,
  ) {
    return this.resources.removeScheduleItem(user.id, org, id, itemId, 'block');
  }
  @Post(':id/assignments')
  @HttpCode(200)
  assign(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: assignment }) body: z.infer<typeof assignment>,
  ) {
    return this.resources.assign(user.id, org, id, body.userId);
  }
  @Delete(':id/assignments/:userId')
  unassign(
    @CurrentUser() user: AuthUser,
    @Param('organisationId', { schema: uuid }) org: string,
    @Param('id', { schema: uuid }) id: string,
    @Param('userId', { schema: uuid }) staff: string,
  ) {
    return this.resources.assign(user.id, org, id, staff, true);
  }
}

@ApiTags('Public booking discovery')
@Public()
@Controller('public')
export class PublicResourcesController {
  constructor(private readonly resources: ResourcesService) {}
  @Get('organisations/:slug/resources')
  list(
    @Param('slug', { schema: z.string().regex(/^[a-z0-9-]{3,80}$/) })
    slug: string,
    @Query({ schema: resourceQuery }) query: z.infer<typeof resourceQuery>,
  ) {
    return this.resources.publicList(slug, query);
  }
  @Get('resources/:id')
  detail(@Param('id', { schema: uuid }) id: string) {
    return this.resources.publicDetail(id);
  }
  @Get('resources/:id/availability')
  availability(
    @Param('id', { schema: uuid }) id: string,
    @Query({ schema: availabilityQuery })
    query: z.infer<typeof availabilityQuery>,
  ) {
    return this.resources.availability(id, query);
  }
}
