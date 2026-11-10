import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/auth/auth_providers.dart';
import '../../../../core/auth/supabase_auth_repository.dart';
import '../../../../core/sync/sync_providers.dart';

class AccountScreen extends ConsumerStatefulWidget {
  const AccountScreen({super.key});

  @override
  ConsumerState<AccountScreen> createState() => _AccountScreenState();
}

class _AccountScreenState extends ConsumerState<AccountScreen> {
  final _formKey = GlobalKey<FormState>();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();

  bool _showEmailForm = false;
  bool _isRegistering = false;
  bool _isBusy = false;

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  void _showMessage(String message) {
    if (!mounted) return;

    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> _signInWithGoogle(
    SupabaseAuthRepository repository,
  ) async {
    setState(() => _isBusy = true);

    try {
      final launched = await repository.signInWithGoogle();

      if (!launched) {
        _showMessage('Could not open Google sign-in. Please try again.');
      }
    } catch (error) {
      _showMessage('Google sign-in failed: $error');
    } finally {
      if (mounted) setState(() => _isBusy = false);
    }
  }

  Future<void> _submitEmail(SupabaseAuthRepository repository) async {
    if (!_formKey.currentState!.validate()) return;

    setState(() => _isBusy = true);

    try {
      if (_isRegistering) {
        final response = await repository.signUp(
          email: _emailController.text,
          password: _passwordController.text,
        );

        if (response.session != null) {
          if (mounted) context.go('/');
        } else {
          _showMessage(
            'Account created. Check your email for a confirmation link.',
          );
        }
      } else {
        await repository.signIn(
          email: _emailController.text,
          password: _passwordController.text,
        );

        if (mounted) context.go('/');
      }
    } catch (error) {
      _showMessage('Authentication failed: $error');
    } finally {
      if (mounted) setState(() => _isBusy = false);
    }
  }

  Future<void> _resetPassword(SupabaseAuthRepository repository) async {
    final email = _emailController.text.trim();

    if (email.isEmpty || !email.contains('@')) {
      _showMessage('Enter your email address first.');
      return;
    }

    setState(() => _isBusy = true);

    try {
      await repository.sendPasswordResetEmail(email);
      _showMessage('Password reset instructions sent to your email.');
    } catch (error) {
      _showMessage('Could not send password reset email: $error');
    } finally {
      if (mounted) setState(() => _isBusy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authStateProvider);

    ref.listen(authStateProvider, (previous, next) {
      if (next.valueOrNull?.session != null && mounted) {
        context.go('/');
      }
    });

    final repositoryAsync = ref.watch(supabaseAuthRepositoryProvider);
    final colors = Theme.of(context).colorScheme;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Account'),
        leading: IconButton(
          tooltip: 'Back',
          icon: const Icon(Icons.arrow_back),
          onPressed: () => context.go('/'),
        ),
      ),
      body: SafeArea(
        child: repositoryAsync.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (error, stackTrace) => _messageView(
            icon: Icons.cloud_off_outlined,
            title: 'Account services unavailable',
            message:
                'Clinical Crumbs could not connect to the account service.',
          ),
          data: (repository) {
            if (repository == null) {
              return _messageView(
                icon: Icons.cloud_off_outlined,
                title: 'Online accounts unavailable',
                message:
                    'Account services have not been configured. Your offline library remains available.',
              );
            }

            final user =
                authState.valueOrNull?.session?.user ?? repository.currentUser;

            if (user != null) {
              return _signedInView(
                  user.email ?? 'Signed-in account', repository);
            }

            return _accountEntryView(repository, colors);
          },
        ),
      ),
    );
  }

  Widget _messageView({
    required IconData icon,
    required String title,
    required String message,
  }) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 48),
            const SizedBox(height: 16),
            Text(title, style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 8),
            Text(message, textAlign: TextAlign.center),
            const SizedBox(height: 24),
            OutlinedButton(
              onPressed: () => context.go('/'),
              child: const Text('Continue to library'),
            ),
          ],
        ),
      ),
    );
  }

  Widget _accountEntryView(
    SupabaseAuthRepository repository,
    ColorScheme colors,
  ) {
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 440),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Image.asset(
                'assets/images/branding/clinical_crumbs_logo.png',
                width: 76,
                height: 76,
              ),
              const SizedBox(height: 20),
              Text(
                'Your learning, across devices.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                      fontWeight: FontWeight.bold,
                    ),
              ),
              const SizedBox(height: 10),
              Text(
                'Sign in to connect your Clinical Crumbs library and keep your learning in sync.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                      color: colors.onSurfaceVariant,
                    ),
              ),
              const SizedBox(height: 32),
              if (!_showEmailForm) ...[
                FilledButton.icon(
                  onPressed:
                      _isBusy ? null : () => _signInWithGoogle(repository),
                  icon: const Icon(Icons.g_mobiledata, size: 28),
                  label: const Text('Continue with Google'),
                ),
                const SizedBox(height: 12),
                OutlinedButton.icon(
                  onPressed: _isBusy
                      ? null
                      : () => setState(() => _showEmailForm = true),
                  icon: const Icon(Icons.email_outlined),
                  label: const Text('Continue with email'),
                ),
              ] else ...[
                Text(
                  _isRegistering ? 'Create your account' : 'Sign in with email',
                  style: Theme.of(context).textTheme.titleLarge,
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 20),
                Form(
                  key: _formKey,
                  child: Column(
                    children: [
                      TextFormField(
                        controller: _emailController,
                        keyboardType: TextInputType.emailAddress,
                        autofillHints: const [AutofillHints.email],
                        decoration: const InputDecoration(
                          labelText: 'Email address',
                          prefixIcon: Icon(Icons.email_outlined),
                          border: OutlineInputBorder(),
                        ),
                        validator: (value) {
                          final email = value?.trim() ?? '';
                          if (!email.contains('@') || email.startsWith('@')) {
                            return 'Enter a valid email address.';
                          }
                          return null;
                        },
                      ),
                      const SizedBox(height: 16),
                      TextFormField(
                        controller: _passwordController,
                        obscureText: true,
                        autofillHints: _isRegistering
                            ? const [AutofillHints.newPassword]
                            : const [AutofillHints.password],
                        decoration: const InputDecoration(
                          labelText: 'Password',
                          prefixIcon: Icon(Icons.lock_outline),
                          border: OutlineInputBorder(),
                        ),
                        validator: (value) {
                          if (value == null || value.isEmpty) {
                            return 'Enter your password.';
                          }
                          if (_isRegistering && value.length < 6) {
                            return 'Use at least 6 characters.';
                          }
                          return null;
                        },
                      ),
                    ],
                  ),
                ),
                if (!_isRegistering)
                  Align(
                    alignment: Alignment.centerRight,
                    child: TextButton(
                      onPressed:
                          _isBusy ? null : () => _resetPassword(repository),
                      child: const Text('Forgot password?'),
                    ),
                  ),
                const SizedBox(height: 12),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: _isBusy ? null : () => _submitEmail(repository),
                    child: Text(_isRegistering ? 'Create account' : 'Sign in'),
                  ),
                ),
                TextButton(
                  onPressed: _isBusy
                      ? null
                      : () => setState(() => _isRegistering = !_isRegistering),
                  child: Text(
                    _isRegistering
                        ? 'Already have an account? Sign in'
                        : 'New to Clinical Crumbs? Create an account',
                  ),
                ),
                TextButton(
                  onPressed: _isBusy
                      ? null
                      : () => setState(() => _showEmailForm = false),
                  child: const Text('Other sign-in options'),
                ),
              ],
              if (_isBusy) ...[
                const SizedBox(height: 20),
                const Center(child: CircularProgressIndicator()),
              ],
              const SizedBox(height: 24),
              TextButton(
                onPressed: _isBusy ? null : () => context.go('/'),
                child: const Text('Not now — continue offline'),
              ),
              const SizedBox(height: 8),
              Text(
                'Your existing offline library stays on this device.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: colors.onSurfaceVariant,
                    ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _syncNow() async {
    setState(() => _isBusy = true);

    try {
      final coordinator = await ref.read(syncCoordinatorProvider.future);

      if (coordinator == null) {
        _showMessage('Sync services are currently unavailable.');
        return;
      }

      final result = await coordinator.sync();

      _showMessage(
        'Sync complete: ${result.uploaded} uploaded, '
        '${result.downloaded} downloaded, '
        '${result.conflicts} conflicts.',
      );
    } catch (error) {
      _showMessage('Sync failed: $error');
    } finally {
      if (mounted) setState(() => _isBusy = false);
    }
  }

  Widget _signedInView(String email, SupabaseAuthRepository repository) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 440),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const CircleAvatar(
                radius: 36,
                child: Icon(Icons.person_outline, size: 36),
              ),
              const SizedBox(height: 20),
              Text(
                'You’re signed in',
                style: Theme.of(context).textTheme.headlineSmall,
              ),
              const SizedBox(height: 8),
              Text(email, textAlign: TextAlign.center),
              const SizedBox(height: 28),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: _isBusy ? null : _syncNow,
                  icon: const Icon(Icons.sync),
                  label: const Text('Sync now'),
                ),
              ),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: () => context.go('/'),
                child: const Text('Continue to Clinical Crumbs'),
              ),
              const SizedBox(height: 8),
              TextButton(
                onPressed: _isBusy
                    ? null
                    : () async {
                        setState(() => _isBusy = true);
                        try {
                          await repository.signOut();
                          if (mounted) {
                            _showMessage('You have been signed out.');
                          }
                        } catch (error) {
                          _showMessage('Could not sign out: $error');
                        } finally {
                          if (mounted) setState(() => _isBusy = false);
                        }
                      },
                child: const Text('Sign out'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
