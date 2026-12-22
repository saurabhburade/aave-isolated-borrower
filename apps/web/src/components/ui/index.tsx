export { buttonVariants } from './button';
export {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Dialog,
  Divider,
} from './compat';
export { Field, FieldDescription, FieldLabel } from './field';
export { Input } from './input';
export { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from './input-group';
export { Label } from './label';
export { MotionButton, type MotionButtonProps } from './motion-button';
export { MotionIcon } from './motion-icon';
export { MotionProvider } from './motion-provider';
export { Skeleton } from './skeleton';
export function Token({ symbol, icon }: { symbol: string; icon?: string }) {
  return (
    <span className="token">
      <span className="token-icon">{icon ?? symbol.slice(0, 1)}</span>
      <strong>{symbol}</strong>
    </span>
  );
}
