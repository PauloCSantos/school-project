import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import type {
  AssistedConfirmationResult,
  AssistedCredentialVerification,
  AssistedFirstAccessOperations,
} from '@/modules/authentication-authorization-management/application/public';
import type { PeopleCredentialCoordinator } from './people-credential.coordinator';
import type { AssistedFirstAccessProfiles } from '@/modules/user-management/application/public';

const attemptLifetimeMs = 30 * 60 * 1000;
const reviewLifetimeMs = 10 * 60 * 1000;
const rateWindowMs = 5 * 60 * 1000;

const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const proof = () => randomBytes(32).toString('base64url');
const unavailable = () =>
  new AppError(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Primeiro acesso indisponível.');
const invalidInput = () =>
  new AppError(
    ErrorKindEnum.BAD_REQUEST,
    'BAD_REQUEST',
    'Dados do primeiro acesso inválidos.'
  );

function matchesSecret(value: string, expected: string): boolean {
  return timingSafeEqual(Buffer.from(digest(value)), Buffer.from(expected));
}

function reviewInput(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidInput();
  const data = value as Record<string, unknown>;
  const { temporaryPassword, accountPassword } = data;
  if (
    Object.keys(data).some(
      field => field !== 'temporaryPassword' && field !== 'accountPassword'
    ) ||
    typeof temporaryPassword !== 'string' ||
    !temporaryPassword.length ||
    temporaryPassword.length > 256 ||
    (accountPassword !== undefined &&
      (typeof accountPassword !== 'string' ||
        !accountPassword.length ||
        accountPassword.length > 256))
  )
    throw invalidInput();
  return { temporaryPassword, accountPassword };
}

function confirmationInput(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidInput();
  const data = value as Record<string, unknown>;
  const { confirmed, reviewProof, newAccountPassword } = data;
  if (
    Object.keys(data).some(
      field => !['confirmed', 'reviewProof', 'newAccountPassword'].includes(field)
    ) ||
    confirmed !== true ||
    typeof reviewProof !== 'string' ||
    !reviewProof.length ||
    reviewProof.length > 256 ||
    (newAccountPassword !== undefined &&
      (typeof newAccountPassword !== 'string' ||
        !newAccountPassword.trim() ||
        Array.from(newAccountPassword).length < 8 ||
        Array.from(newAccountPassword).length > 128))
  )
    throw invalidInput();
  return { reviewProof, newAccountPassword };
}

type MembershipPublication = Pick<
  PeopleCredentialCoordinator,
  'publishAssisted' | 'assistedMembershipEligible'
>;

export class AssistedFirstAccessCoordinator implements AssistedFirstAccessOperations {
  private readonly commandSecret = randomBytes(32);
  private readonly requests = new Map<string, { remaining: number; expiresAt: number }>();

  constructor(
    private readonly profiles: AssistedFirstAccessProfiles,
    private readonly identity: AssistedCredentialVerification,
    private readonly memberships: MembershipPublication,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: () => Date = () => new Date()
  ) {}

  private limit(key: string, now: number, maximum: number): void {
    for (const [id, prior] of this.requests)
      if (prior.expiresAt <= now) this.requests.delete(id);
    const window = this.requests.get(key);
    if (window && window.remaining > 0) {
      window.remaining--;
      return;
    }
    if (!window && this.requests.size < 4096) {
      this.requests.set(key, { remaining: maximum - 1, expiresAt: now + rateWindowMs });
      return;
    }
    throw new AppError(
      ErrorKindEnum.FORBIDDEN,
      'RATE_LIMITED',
      'Limite de tentativas atingido.'
    );
  }

  start(client: string) {
    this.limit('start:' + client, this.clock().getTime(), 30);
    return this.unitOfWork.write(async () => {
      const now = this.clock().getTime();
      const attemptProof = proof();
      const expiresAt = now + attemptLifetimeMs;
      const id = randomUUID();
      this.profiles.openAttempt({ id, proofHash: digest(attemptProof), expiresAt }, now);
      return {
        data: {
          attemptId: id,
          attemptProof,
          expiresAt: new Date(expiresAt).toISOString(),
        },
      };
    });
  }

  private provenAttempt(id: string, attemptProof: string, now: number) {
    const attempt = this.profiles.attempt(id);
    if (
      !attempt ||
      attempt.expiresAt <= now ||
      !matchesSecret(attemptProof, attempt.proofHash)
    )
      throw unavailable();
    return attempt;
  }

  review(client: string, id: string, attemptProof: string, value: unknown) {
    this.limit('review-client:' + client, this.clock().getTime(), 60);
    return this.unitOfWork.write(async () => {
      const now = this.clock().getTime();
      const attempt = this.provenAttempt(id, attemptProof, now);
      this.limit('review-attempt:' + id, now, 12);
      const input = reviewInput(value);
      const profile = this.profiles.boundProfile(attempt, now);
      if (
        !profile ||
        !attempt.binding ||
        !matchesSecret(input.temporaryPassword, attempt.binding.issuanceHash)
      )
        throw unavailable();
      const email = profile.submitted.email;
      const credential = await this.identity.assistedIdentity(email);
      if (credential) {
        if (input.accountPassword === undefined) {
          if (!this.profiles.boundProfile(attempt, this.clock().getTime()))
            throw unavailable();
          return { data: { action: 'authenticate-account' as const } };
        }
        const verified = await this.identity.verifyAssistedIdentity(
          email,
          input.accountPassword
        );
        if (verified !== credential) throw unavailable();
      } else if (input.accountPassword !== undefined) {
        throw unavailable();
      }
      const reviewedAt = this.clock().getTime();
      if (!this.profiles.boundProfile(attempt, reviewedAt)) throw unavailable();
      const reviewProof = proof();
      this.profiles.saveAttempt({
        ...attempt,
        review: {
          proofHash: digest(reviewProof),
          expiresAt: Math.min(attempt.expiresAt, reviewedAt + reviewLifetimeMs),
          credential,
          submittedDigest: digest(JSON.stringify(profile.submitted)),
        },
      });
      return {
        data: {
          submitted: profile.submitted,
          reviewProof,
          accountAction: credential
            ? ('reuse-account' as const)
            : ('define-password' as const),
        },
      };
    });
  }

  confirm(
    client: string,
    id: string,
    attemptProof: string,
    value: unknown,
    key: string,
    replayOnly: boolean
  ): Promise<AssistedConfirmationResult> {
    this.limit('confirm-client:' + client, this.clock().getTime(), 60);
    const input = confirmationInput(value);
    const commandDigest = createHmac('sha256', this.commandSecret)
      .update(JSON.stringify([input.reviewProof, input.newAccountPassword ?? null]))
      .digest('base64url');
    if (replayOnly) return this.recover(id, attemptProof, key, commandDigest);

    return this.unitOfWork.write(async () => {
      const now = this.clock().getTime();
      const attempt = this.provenAttempt(id, attemptProof, now);
      this.limit('confirm-attempt:' + id, now, 12);
      const review = attempt.review;
      const target = this.profiles.boundProfile(attempt, now);
      if (
        !target ||
        !review ||
        review.expiresAt <= now ||
        !matchesSecret(input.reviewProof, review.proofHash) ||
        digest(JSON.stringify(target.submitted)) !== review.submittedDigest
      )
        throw unavailable();
      const { email, role } = target.submitted;
      if ((await this.identity.assistedIdentity(email)) !== review.credential)
        throw unavailable();
      const password = input.newAccountPassword;
      if ((review.credential === null) === (password === undefined)) throw invalidInput();

      const publishingAt = this.clock().getTime();
      if (
        review.expiresAt <= publishingAt ||
        !this.profiles.boundProfile(attempt, publishingAt)
      )
        throw unavailable();
      const published = await this.memberships.publishAssisted(
        target.organizationId,
        target.submitted,
        password
      );
      const credential = await this.identity.assistedIdentity(email);
      const committedAt = this.clock().getTime();
      if (!credential || review.expiresAt <= committedAt) throw unavailable();
      this.profiles.markActivated(attempt, published, committedAt);
      this.profiles.saveAttempt({
        id: attempt.id,
        proofHash: attempt.proofHash,
        expiresAt: attempt.expiresAt,
        result: {
          key,
          digest: commandDigest,
          organizationId: target.organizationId,
          membershipId: published.membershipId,
          email,
          role,
          credential,
        },
      });
      return { data: { membershipId: published.membershipId, eligible: true } };
    });
  }

  private recover(
    id: string,
    attemptProof: string,
    key: string,
    commandDigest: string
  ): Promise<AssistedConfirmationResult> {
    return this.unitOfWork.read(async () => {
      const attempt = this.provenAttempt(id, attemptProof, this.clock().getTime());
      const { result } = attempt;
      if (
        !result ||
        result.key !== key ||
        result.digest !== commandDigest ||
        (await this.identity.assistedIdentity(result.email)) !== result.credential ||
        !(await this.memberships.assistedMembershipEligible(
          result.organizationId,
          result.email,
          result.role,
          result.membershipId
        ))
      )
        throw unavailable();
      if (attempt.expiresAt <= this.clock().getTime()) throw unavailable();
      return { data: { membershipId: result.membershipId, eligible: true } };
    });
  }
}
