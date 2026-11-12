import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { User } from '@prisma/client';
import { PinService } from './pin/pin.service';
import { WebAuthnService } from './webauthn/webauthn.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';

@Injectable()
export class AuthService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly pinService: PinService,
    private readonly webAuthnService: WebAuthnService,
    private readonly prisma: PrismaService,
  ) {}

  // ─── PIN ───────────────────────────────────────────────────────────────────

  async initPinAndLogin(
    identificationNumber: string,
    pin: string,
    ip: string,
    activationCode: string,
  ): Promise<{ access_token: string; user: UserPublic }> {
    const user = await this.pinService.initPin(
      identificationNumber,
      pin,
      ip,
      activationCode,
    );
    const access_token = await this.generateJwt(user, 'pin');
    return { access_token, user: this.toPublic(user) };
  }

  async loginWithPin(
    identificationNumber: string,
    pin: string,
    ip: string,
  ): Promise<{ access_token: string; user: UserPublic }> {
    const user = await this.pinService.verifyPin(identificationNumber, pin, ip);
    const access_token = await this.generateJwt(user, 'pin');
    return { access_token, user: this.toPublic(user) };
  }

  // ─── WebAuthn ──────────────────────────────────────────────────────────────

  async loginWithWebAuthn(
    identificationNumber: string,
    webauthnResponse: AuthenticationResponseJSON,
  ): Promise<{ access_token: string; user: UserPublic }> {
    const user = await this.webAuthnService.verifyAuthentication(
      identificationNumber,
      webauthnResponse,
    );
    const access_token = await this.generateJwt(user, 'webauthn');
    return { access_token, user: this.toPublic(user) };
  }

  async registerWebAuthnAndLogin(
    identificationNumber: string,
    webauthnResponse: RegistrationResponseJSON,
    activationCode: string,
  ): Promise<{ access_token: string; user: UserPublic }> {
    const user = await this.webAuthnService.verifyRegistrationByIdentification(
      identificationNumber,
      webauthnResponse,
      activationCode,
    );
    const access_token = await this.generateJwt(user, 'webauthn');
    return { access_token, user: this.toPublic(user) };
  }

  // ─── JWT ───────────────────────────────────────────────────────────────────

  /**
   * `amr` registra CÓMO se autenticó el usuario. La firma electrónica lo usa
   * como evidencia (sesión biométrica o no) en vez de confiar en el cliente.
   */
  async generateJwt(
    user: User,
    amr: 'pin' | 'webauthn' | 'oauth',
  ): Promise<string> {
    const org = await this.prisma.organization.findUnique({
      where: { id: user.org_id },
      select: { name: true },
    });
    return this.jwtService.sign({
      sub: user.id,
      orgId: user.org_id,
      orgName: org?.name ?? '',
      role: user.role,
      jobTitle: user.job_title,
      amr,
    });
  }

  private toPublic(user: User): UserPublic {
    return {
      id: user.id,
      name: user.name,
      identification_number: user.identification_number,
      job_title: user.job_title,
      role: user.role,
      org_id: user.org_id,
      work_location_id: user.work_location_id,
      pin_enabled: user.pin_enabled,
    };
  }
}

export interface UserPublic {
  id: string;
  name: string;
  identification_number: string;
  job_title: string;
  role: string;
  org_id: string;
  work_location_id: string | null;
  pin_enabled: boolean;
}
