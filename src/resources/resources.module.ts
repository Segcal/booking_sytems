import { Module } from '@nestjs/common';
import { OrganisationsModule } from '../organisations/organisations.module';
import { SchedulingModule } from '../scheduling/scheduling.module';
import {
  PublicResourcesController,
  ResourcesController,
} from './resources.controller';
import { ResourcesService } from './resources.service';
@Module({
  imports: [OrganisationsModule, SchedulingModule],
  controllers: [ResourcesController, PublicResourcesController],
  providers: [ResourcesService],
  exports: [ResourcesService],
})
export class ResourcesModule {}
