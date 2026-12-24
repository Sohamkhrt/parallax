import type { Duplex } from "node:stream";

/** A machine by whatever name the platform under it has for it. */
export type MachineId = string;

/** What the stage needs of the platform that runs the machines: virtax, or a stand-in on a developer's computer. */
export interface Machines {
  /** The machine everyone watches. It is there before anyone comes and is never stopped by a viewer. */
  stream(): Promise<MachineId>;
  /** A new machine that carries on from where `source` is now. */
  copy(source: MachineId): Promise<MachineId>;
  /** A connection to the screen program inside the machine. */
  connect(machine: MachineId): Promise<Duplex>;
  remove(machine: MachineId): Promise<void>;
  close(): Promise<void>;
}
