import { Module } from '@nestjs/common';
import { OrganisationsController } from './organisations.controller';
import { OrganisationsService } from './organisations.service';
import { AccessService } from './access.service';

@Module({
  controllers: [OrganisationsController],
  providers: [OrganisationsService, AccessService],
  exports: [AccessService],
})
export class OrganisationsModule {}
