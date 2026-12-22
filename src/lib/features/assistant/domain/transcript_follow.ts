const NEAR_END_PX = 24;
const AT_END_PX = 1;

export type TranscriptScroll = {
  previous_top: number;
  top: number;
  distance_to_end: number;
};

// Decides whether the transcript keeps to its end after a scroll event. Shorter
// content also moves the position up, but it leaves the view at the end, so only
// an upward move that stops short of the end is the user reading back.
export function follows_after_scroll(
  was_following: boolean,
  { previous_top, top, distance_to_end }: TranscriptScroll,
): boolean {
  if (distance_to_end <= AT_END_PX) return true;
  if (top < previous_top) return false;
  if (top > previous_top && distance_to_end <= NEAR_END_PX) return true;
  return was_following;
}
