export interface SendEmailInput {
  readonly recipient: string;
  readonly subject: string;
  readonly template: string;
  readonly payload: Record<string, unknown>;
}

/**
 * Transactional email delivery port (implemented by Infrastructure SMTP/API adapter).
 */
export interface IMailerService {
  send(input: SendEmailInput): Promise<void>;
}
