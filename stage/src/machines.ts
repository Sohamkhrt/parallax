import type { Duplex } from "node:stream";

/** A machine by whatever name the platform under it has for it. */
export type MachineId = string;

/** What the stage needs of the platform that runs the machines: virtax, or a stand-in on a developer's computer. */
export interface Machines {
  /** A new machine for everyone to watch. */
  stream(): Promise<MachineId>;
  /** A new machine that carries on from where `source` is now. */
  copy(source: MachineId): Promise<MachineId>;
  /** Whether the stream has to move to a new machine soon, because this one cannot be copied much more often. */
  worn(source: MachineId): boolean;
  /** A connection to the screen program inside the machine. */
  connect(machine: MachineId): Promise<Duplex>;
  /** Removes a machine. One that is being copied is copied first. */
  remove(machine: MachineId): Promise<void>;
  close(): Promise<void>;
}
