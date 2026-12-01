import { ref, createApp, h } from 'vue';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { lang } from '@/lang';

const DIALOG_CLEANUP_DELAY = 200;

type DialogOptions = {
  title: string;
  content: string;
  positiveText?: string;
  positivePendingText?: string;
  negativeText?: string;
  type?: 'info' | 'warning' | 'error' | 'success';
  positiveVariant?: 'default' | 'destructive' | 'outline' | 'secondary';
  negativeVariant?: 'default' | 'destructive' | 'outline' | 'secondary';
  onPositiveClick?: () => void | Promise<void>;
  onNegativeClick?: () => void | Promise<void>;
  focusFallback?: () => HTMLElement | null;
};

type DialogReturn = {
  warning: (options: DialogOptions) => void;
  info: (options: DialogOptions) => void;
  error: (options: DialogOptions) => void;
  success: (options: DialogOptions) => void;
};

export const useDialogService = (): DialogReturn => {
  const createDialog = (options: DialogOptions) => {
    const container = document.createElement('div');
    const trigger = document.activeElement;
    document.body.appendChild(container);

    const open = ref(true);
    const pending = ref(false);
    const error = ref('');
    const positiveVariant =
      options.positiveVariant ??
      (options.type === 'warning' || options.type === 'error' ? 'destructive' : 'default');

    const handleOpenChange = (isOpen: boolean) => {
      if (isOpen || pending.value || !open.value) return;
      open.value = false;
      setTimeout(() => {
        app.unmount();
        container.remove();
      }, DIALOG_CLEANUP_DELAY);
    };

    const handlePositive = async () => {
      if (pending.value || !open.value) return;
      pending.value = true;
      error.value = '';
      try {
        await options.onPositiveClick?.();
      } catch (cause) {
        const details = cause instanceof Error ? cause.message : String(cause ?? '');
        error.value = details || lang.global.t('dialogOps.actionFailed');
      } finally {
        pending.value = false;
      }
      if (!error.value) handleOpenChange(false);
    };

    const restoreFocus = (event: Event) => {
      const target =
        trigger instanceof HTMLElement && trigger.isConnected && trigger !== document.body
          ? trigger
          : options.focusFallback?.();
      if (!target) return;
      event.preventDefault();
      target.focus();
    };

    const app = createApp({
      setup() {
        return () =>
          h(
            AlertDialog,
            { open: open.value, 'onUpdate:open': handleOpenChange },
            {
              default: () =>
                h(
                  AlertDialogContent,
                  { onCloseAutoFocus: restoreFocus, showDefaultDescription: false },
                  {
                    default: () => [
                      h(AlertDialogHeader, null, {
                        default: () => [
                          h(AlertDialogTitle, null, { default: () => options.title }),
                          h(AlertDialogDescription, null, { default: () => options.content }),
                        ],
                      }),
                      h(
                        'div',
                        {
                          role: 'alert',
                          class: error.value
                            ? 'text-sm text-destructive-text break-words'
                            : 'sr-only',
                        },
                        error.value,
                      ),
                      h(
                        'div',
                        { role: 'status', class: 'sr-only' },
                        pending.value
                          ? options.positivePendingText || lang.global.t('dialogOps.executing')
                          : '',
                      ),
                      h(AlertDialogFooter, null, {
                        default: () => [
                          options.negativeText
                            ? h(
                                AlertDialogCancel,
                                {
                                  onClick: options.onNegativeClick,
                                  disabled: pending.value,
                                  class: options.negativeVariant
                                    ? buttonVariants({ variant: options.negativeVariant })
                                    : undefined,
                                },
                                { default: () => options.negativeText },
                              )
                            : null,
                          h(
                            Button,
                            {
                              type: 'button',
                              onClick: handlePositive,
                              disabled: pending.value,
                              variant: positiveVariant,
                            },
                            {
                              default: () =>
                                pending.value
                                  ? options.positivePendingText ||
                                    lang.global.t('dialogOps.executing')
                                  : options.positiveText || lang.global.t('dialogOps.confirm'),
                            },
                          ),
                        ],
                      }),
                    ],
                  },
                ),
            },
          );
      },
    });

    app.mount(container);
  };

  return {
    warning: (options: DialogOptions) => createDialog({ ...options, type: 'warning' }),
    info: (options: DialogOptions) => createDialog({ ...options, type: 'info' }),
    error: (options: DialogOptions) => createDialog({ ...options, type: 'error' }),
    success: (options: DialogOptions) => createDialog({ ...options, type: 'success' }),
  };
};
