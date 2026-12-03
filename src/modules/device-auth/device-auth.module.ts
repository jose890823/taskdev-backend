import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { User } from '../auth/entities/user.entity';
import { ActiveSession } from '../security/entities/active-session.entity';
import { DeviceAuthController } from './device-auth.controller';
import { DeviceAuthService } from './device-auth.service';
import { DeviceAuthorization } from './entities/device-authorization.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([DeviceAuthorization, ActiveSession, User]),
    AuthModule,
  ],
  controllers: [DeviceAuthController],
  providers: [DeviceAuthService],
  exports: [DeviceAuthService],
})
export class DeviceAuthModule {}
