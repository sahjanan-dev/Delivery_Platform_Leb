import { AppException } from "./app-exception";

// 409 — the record can't be changed or removed because other records depend on it
export class ConflictException extends AppException {
  constructor(message = "This record is still in use") {
    super(409, "CONFLICT", message);
  }
}
