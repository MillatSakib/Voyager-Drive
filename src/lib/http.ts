import { NextResponse } from "next/server";
import { ZodError } from "zod";

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly isOperational: boolean;

  constructor(message: string, statusCode: number = 500, code: string = "INTERNAL_SERVER_ERROR") {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class BadRequestError extends AppError {
  constructor(message: string = "Bad Request", code: string = "BAD_REQUEST") {
    super(message, 400, code);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message: string = "Unauthorized", code: string = "UNAUTHORIZED") {
    super(message, 401, code);
  }
}

export class ForbiddenError extends AppError {
  constructor(message: string = "Forbidden", code: string = "FORBIDDEN") {
    super(message, 403, code);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string = "Not Found", code: string = "NOT_FOUND") {
    super(message, 404, code);
  }
}

export class ConflictError extends AppError {
  constructor(message: string = "Conflict", code: string = "CONFLICT") {
    super(message, 409, code);
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message: string = "Payload Too Large", code: string = "PAYLOAD_TOO_LARGE") {
    super(message, 413, code);
  }
}

export class RangeNotSatisfiableError extends AppError {
  constructor(message: string = "Range Not Satisfiable", code: string = "RANGE_NOT_SATISFIABLE") {
    super(message, 416, code);
  }
}

export class UnprocessableEntityError extends AppError {
  constructor(message: string = "Unprocessable Entity", code: string = "UNPROCESSABLE_ENTITY") {
    super(message, 422, code);
  }
}

export class TooManyRequestsError extends AppError {
  constructor(message: string = "Too Many Requests", code: string = "TOO_MANY_REQUESTS") {
    super(message, 429, code);
  }
}

export class InsufficientCapacityError extends AppError {
  constructor(message: string = "Insufficient Storage Capacity", code: string = "INSUFFICIENT_CAPACITY") {
    super(message, 507, code);
  }
}

export function okResponse<T>(data?: T, status: number = 200, headers: HeadersInit = {}): NextResponse {
  return NextResponse.json(
    {
      ok: true,
      ...(data !== undefined ? (typeof data === "object" && !Array.isArray(data) ? data : { data }) : {}),
    },
    { status, headers }
  );
}

export function errorResponse(error: unknown, fallbackStatus: number = 500): NextResponse {
  if (error instanceof ZodError) {
    const message = error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join(", ");
    return NextResponse.json(
      {
        ok: false,
        error: message,
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  }

  if (error instanceof AppError) {
    return NextResponse.json(
      {
        ok: false,
        error: error.message,
        code: error.code,
      },
      { status: error.statusCode }
    );
  }

  // Sanitize internal errors - NEVER leak stack traces or internal secrets to client
  console.error("Internal Server Error:", error instanceof Error ? error.message : error);
  return NextResponse.json(
    {
      ok: false,
      error: "An unexpected error occurred",
      code: "INTERNAL_SERVER_ERROR",
    },
    { status: fallbackStatus }
  );
}
