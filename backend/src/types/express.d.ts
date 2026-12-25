import 'express';

export interface AuthContext {
  userId: string;
  sessionId: string;
  roles: string[];
}

declare module 'express-serve-static-core' {
  interface Request {
    requestId?: string;
    auth?: AuthContext;
  }
}
