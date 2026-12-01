import { FocusTimerVisual, type FocusTimerVisualProps } from './FocusTimerVisual';

export type SnakeCircularTimerProps = Omit<FocusTimerVisualProps, 'style'>;

export function SnakeCircularTimer(props: SnakeCircularTimerProps) {
  return <FocusTimerVisual style="snake" {...props} />;
}
