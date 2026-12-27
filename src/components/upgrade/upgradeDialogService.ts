import { isMobile } from '@/mobile/platform';
import { openAccount } from '@/mobile/account';
import type { PaidFeature } from '../../common';

export type UpgradeDialogOptions = { coverCta?: boolean };

type OpenUpgradeDialogFn = ((feature?: PaidFeature, options?: UpgradeDialogOptions) => void) | null;

let openUpgradeDialogFn: OpenUpgradeDialogFn = null;

export const registerUpgradeDialog = (fn: OpenUpgradeDialogFn): void => {
  openUpgradeDialogFn = fn;
};

export const openUpgradeDialog = (feature?: PaidFeature, options?: UpgradeDialogOptions): void => {
  if (isMobile) return openAccount();
  if (openUpgradeDialogFn) {
    openUpgradeDialogFn(feature, options);
  }
};
