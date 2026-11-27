/**
 * Confined local-attachment path helpers.
 *
 * The path-only functions are deliberately pure. LocalFileResolver adds a
 * small per-document cache for successful realpath/stat lookups.
 */

import * as path from "node:path";
import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";

export interface LocalFileInfo {
  /** Canonical path, guaranteed to be inside the resolver's real root. */
  path: string;
  size: number;
  mtimeMs: number;
}

/** True when candidate is root itself or one of its descendants. */
export function isPathInside(root: string, candidate: string): boolean {
  if (!root || !candidate) return false;
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

/** Path equality using the platform's own case and separator rules. */
export function pathsEqual(left: string, right: string): boolean {
  return !!left && !!right && path.relative(path.resolve(left), path.resolve(right)) === "";
}

/** Attachment references must be relative, single filenames/paths without a scheme. */
export function isSafeRelativePath(filename: string): boolean {
  if (!filename || filename.length > 4096 || filename.includes("\0")) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(filename)) return false;
  return !(
    path.posix.isAbsolute(filename) ||
    path.win32.isAbsolute(filename)
  );
}

/** Lexically resolve a relative attachment while rejecting traversal outside root. */
export function resolveConfinedPath(root: string, filename: string): string | undefined {
  if (!isSafeRelativePath(filename)) return undefined;
  const resolvedRoot = path.resolve(root);
  const candidate = path.resolve(resolvedRoot, filename);
  return isPathInside(resolvedRoot, candidate) ? candidate : undefined;
}

/**
 * Resolves attachments against one source directory. Successful lookups cache
 * both the canonical path and stat result; misses are not cached so newly
 * created attachments become visible on the next refresh.
 */
export class LocalFileResolver {
  private readonly root: string;
  private realRoot: string | undefined;
  private readonly files = new Map<string, LocalFileInfo>();

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  resolve(filename: string): string | undefined {
    return this.stat(filename)?.path;
  }

  stat(filename: string): LocalFileInfo | undefined {
    const candidate = resolveConfinedPath(this.root, filename);
    if (!candidate) return undefined;
    const key = process.platform === "win32" ? candidate.toLowerCase() : candidate;

    try {
      this.realRoot ??= realpathSync(this.root);
      const real = realpathSync(candidate);
      if (!isPathInside(this.realRoot, real)) return undefined;
      const cached = this.files.get(key);
      if (cached && pathsEqual(cached.path, real)) return cached;

      const info = statSync(real);
      if (!info.isFile()) return undefined;
      const resolved = { path: real, size: info.size, mtimeMs: info.mtimeMs };
      this.files.set(key, resolved);
      return resolved;
    } catch {
      return undefined;
    }
  }

  read(filename: string, maximumBytes: number): Buffer | undefined {
    const resolved = this.stat(filename);
    if (!resolved || !Number.isSafeInteger(maximumBytes) || maximumBytes < 0) return undefined;

    let descriptor: number | undefined;
    try {
      descriptor = openSync(resolved.path, "r");
      const info = fstatSync(descriptor);
      if (!info.isFile() || info.size > maximumBytes) return undefined;

      const buffer = Buffer.alloc(maximumBytes + 1);
      let length = 0;
      while (length < buffer.length) {
        const count = readSync(descriptor, buffer, length, buffer.length - length, length);
        if (count === 0) break;
        length += count;
      }
      return length <= maximumBytes ? buffer.subarray(0, length) : undefined;
    } catch {
      return undefined;
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
    }
  }

  /** Called when the source document changes or the panel is rebound. */
  invalidate(): void {
    this.files.clear();
    this.realRoot = undefined;
  }
}
