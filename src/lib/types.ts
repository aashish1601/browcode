export interface EnvironmentFile {
  name: string;
  content: string;
  type: "code" | "data" | "readme";
}

export interface Task {
  id: string;
  environmentId: string;
  order: number;
  title: string;
  instructions: string;
  starterCode: string;
  expectedOutput: string;
  hints: string[];
}

export type ExecutionMode = "auto" | "browser" | "cloud";

export interface Environment {
  id: string;
  slug: string;
  name: string;
  description: string;
  language: "python" | "javascript" | "sql";
  packages: string[];
  files: EnvironmentFile[];
  starterCode: string;
  tasks: Task[];
  executionMode: ExecutionMode;
  cloudSecondsUsed: number;
  cloudSecondsLimit: number;
  createdAt: string;
  updatedAt: string;
  ownerId: string;
}

export interface Session {
  id: string;
  environmentId: string;
  userId: string;
  code: string;
  currentTaskId: string | null;
  taskCodeMap: Record<string, string>;
  completedTaskIds: string[];
  lastActive: string;
}

export interface DeviceInfo {
  browser: string;
  os: string;
  screenWidth: number;
}

export interface StudentPresence {
  id: string;
  userId: string;
  environmentId: string;
  deviceInfo: DeviceInfo;
  currentTaskId: string | null;
  currentTaskTitle: string;
  hasError: boolean;
  errorMessage: string;
  lastHeartbeat: string;
  isOnline: boolean;
}
