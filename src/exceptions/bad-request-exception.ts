import { AppException } from "./app-exception";

// 400 — the input passed the schema but the request still can't be done (e.g. a self-crossing zone shape)
export class BadRequestException extends AppException {
  constructor(message = "Invalid request", code = "BAD_REQUEST") {
    super(400, code, message);
  }
}
