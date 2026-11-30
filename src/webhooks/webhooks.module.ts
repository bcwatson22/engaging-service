import { Module } from '@nestjs/common';

import { AskModule } from '../ask/ask.module.ts';
import { RenderModule } from '../render/render.module';
import { SignatureGuard } from './signature.guard';
import { WebhooksController } from './webhooks.controller';

@Module({
  imports: [RenderModule, AskModule],
  controllers: [WebhooksController],
  providers: [SignatureGuard],
})
export class WebhooksModule {}
