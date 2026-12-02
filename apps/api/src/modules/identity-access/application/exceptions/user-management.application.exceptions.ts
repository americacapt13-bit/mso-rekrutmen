import { ApplicationException } from '../../../../application/ports';

export class InvalidUserInputException extends ApplicationException {
  constructor(message: string) {
    super('INVALID_USER_INPUT', message);
  }
}
