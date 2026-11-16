import { Module } from '@nestjs/common';
import { ZaiModule } from '../zai/zai.module';
import { PlaygroundController } from './playground.controller';
import { PlaygroundService } from './playground.service';

/**
 * The Zai test console. Stands alone: the only thing it takes from the rest of the API is the Zai
 * credential in use (`ZaiModule` exports `ZaiClientSource`). To remove the console, delete this
 * folder and its one import in `app.module.ts`.
 */
@Module({
  imports: [ZaiModule],
  controllers: [PlaygroundController],
  providers: [PlaygroundService],
})
export class PlaygroundModule {}
