import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/auth/auth_providers.dart';
import '../../../../core/auth/supabase_auth_repository.dart';
import '../../../../core/sync/sync_providers.dart';
import '../../../../core/sync/sync_coordinator.dart';

class AccountBottomSheet extends ConsumerStatefulWidget {
  const AccountBottomSheet({super.key});

  @override
  ConsumerState<AccountBottomSheet> createState() => _AccountBottomSheetState();
}

class _AccountBottomSheetState extends ConsumerState<AccountBottomSheet> {
  bool _isSyncing = false;
  bool _isSigningOut = false;
  SyncResult? _syncResult;
  String? _syncError;

  Future<void> _sync() async {
    setState(() {
      _isSyncing = true;
      _syncResult = null;
      _syncError = null;
    });

    try {
      final coordinator = await ref.read(syncCoordinatorProvider.future);

      if (coordinator == null) {
        throw StateError('Online sync is currently unavailable.');
      }

      final result = await coordinator.sync();

      if (mounted) {
        setState(() => _syncResult = result);
      }
    } catch (error) {
      if (mounted) {
        setState(() => _syncError = error.toString());
      }
    } finally {
      if (mounted) setState(() => _isSyncing = false);
    }
  }

  Future<void> _signInWithGoogle(
    SupabaseAuthRepository repository,
  ) async {
    try {
      final launched = await repository.signInWithGoogle();

      if (!mounted) return;

      if (launched) {
        Navigator.of(context).pop();
      } else {
        _showMessage('Could not open Google sign-in. Please try again.');
      }
    } catch (error) {
      if (mounted) {
        _showMessage('Google sign-in failed: $error');
      }
    }
  }

  Future<void> _signOut(SupabaseAuthRepository repository) async {
    setState(() => _isSigningOut = true);

    try {
      await repository.signOut();

      if (!mounted) return;

      Navigator.of(context).pop();
    } catch (error) {
      if (mounted) {
        setState(() => _isSigningOut = false);
        _showMessage('Could not sign out: $error');
      }
    }
  }

  void _showMessage(String message) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authStateProvider);
    final repositoryAsync = ref.watch(supabaseAuthRepositoryProvider);
    final user = authState.valueOrNull?.session?.user ??
        repositoryAsync.valueOrNull?.currentUser;
    final metadata = user?.userMetadata ?? const <String, dynamic>{};

    final metadataName =
        (metadata['full_name'] ?? metadata['name'])?.toString().trim();
    final email = user?.email;
    final name = metadataName != null && metadataName.isNotEmpty
        ? metadataName
        : (email?.split('@').first ?? 'Your account');
    final avatarUrl =
        (metadata['avatar_url'] ?? metadata['picture'])?.toString();

    final colors = Theme.of(context).colorScheme;
    final repository = repositoryAsync.valueOrNull;

    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(24, 12, 24, 28),
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 480),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Center(
                  child: Container(
                    width: 36,
                    height: 4,
                    decoration: BoxDecoration(
                      color: colors.outlineVariant,
                      borderRadius: BorderRadius.circular(4),
                    ),
                  ),
                ),
                const SizedBox(height: 20),
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        'Your account',
                        style: Theme.of(context).textTheme.titleLarge?.copyWith(
                              fontWeight: FontWeight.bold,
                            ),
                      ),
                    ),
                    IconButton(
                      tooltip: 'Close',
                      onPressed: () => Navigator.of(context).pop(),
                      icon: const Icon(Icons.close),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                if (repositoryAsync.isLoading && user == null)
                  const Center(
                    child: Padding(
                      padding: EdgeInsets.all(24),
                      child: CircularProgressIndicator(),
                    ),
                  )
                else if (user != null) ...[
                  Row(
                    children: [
                      _AccountAvatar(
                        name: name,
                        imageUrl: avatarUrl,
                        radius: 28,
                      ),
                      const SizedBox(width: 16),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              name,
                              style: Theme.of(context)
                                  .textTheme
                                  .titleMedium
                                  ?.copyWith(fontWeight: FontWeight.w700),
                            ),
                            if (email != null)
                              Text(
                                email,
                                style: Theme.of(context).textTheme.bodyMedium,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                            const SizedBox(height: 4),
                            Row(
                              children: [
                                Icon(
                                  Icons.check_circle,
                                  size: 14,
                                  color: colors.primary,
                                ),
                                const SizedBox(width: 5),
                                Text(
                                  'Signed in',
                                  style: Theme.of(context)
                                      .textTheme
                                      .labelSmall
                                      ?.copyWith(color: colors.primary),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 24),
                  const Divider(),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Icon(Icons.sync, color: colors.primary),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Sync your library',
                              style: Theme.of(context)
                                  .textTheme
                                  .titleSmall
                                  ?.copyWith(fontWeight: FontWeight.w700),
                            ),
                            Text(
                              'Keep your learning updated across devices.',
                              style: Theme.of(context)
                                  .textTheme
                                  .bodySmall
                                  ?.copyWith(color: colors.onSurfaceVariant),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 14),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton.icon(
                      onPressed: _isSyncing ? null : _sync,
                      icon: _isSyncing
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                              ),
                            )
                          : const Icon(Icons.sync),
                      label: Text(_isSyncing ? 'Syncing...' : 'Sync now'),
                    ),
                  ),
                  if (_syncResult != null) ...[
                    const SizedBox(height: 12),
                    _SyncResultView(result: _syncResult!),
                  ],
                  if (_syncError != null) ...[
                    const SizedBox(height: 12),
                    Text(
                      'Sync failed: $_syncError',
                      style: TextStyle(color: colors.error),
                    ),
                  ],
                  const SizedBox(height: 12),
                  const Divider(),
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: const Icon(Icons.logout),
                    title: const Text('Sign out'),
                    trailing: _isSigningOut
                        ? const SizedBox(
                            width: 20,
                            height: 20,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : null,
                    enabled: !_isSigningOut && !_isSyncing,
                    onTap:
                        repository == null ? null : () => _signOut(repository),
                  ),
                ] else if (repository != null) ...[
                  Text(
                    'Sign in to sync your learning across devices.',
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
                  const SizedBox(height: 20),
                  FilledButton.icon(
                    onPressed: () => _signInWithGoogle(repository),
                    icon: const Icon(Icons.g_mobiledata, size: 28),
                    label: const Text('Continue with Google'),
                  ),
                  const SizedBox(height: 10),
                  OutlinedButton.icon(
                    onPressed: () {
                      Navigator.of(context).pop();
                      context.go('/account');
                    },
                    icon: const Icon(Icons.email_outlined),
                    label: const Text('Continue with email'),
                  ),
                ] else
                  Text(
                    'Account services are currently unavailable. '
                    'Your offline library remains accessible.',
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _SyncResultView extends StatelessWidget {
  const _SyncResultView({required this.result});

  final SyncResult result;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;

    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: colors.surfaceContainerLow,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                result.conflicts > 0
                    ? Icons.warning_amber_rounded
                    : Icons.check_circle_outline,
                color: result.conflicts > 0 ? colors.error : colors.primary,
                size: 20,
              ),
              const SizedBox(width: 8),
              Text(
                result.conflicts > 0
                    ? 'Sync completed with conflicts'
                    : 'Sync complete',
                style: Theme.of(context).textTheme.titleSmall,
              ),
            ],
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 16,
            runSpacing: 8,
            children: [
              _ResultCount(label: 'Uploaded', value: result.uploaded),
              _ResultCount(label: 'Downloaded', value: result.downloaded),
              _ResultCount(label: 'Unchanged', value: result.unchanged),
              _ResultCount(label: 'Conflicts', value: result.conflicts),
            ],
          ),
        ],
      ),
    );
  }
}

class _ResultCount extends StatelessWidget {
  const _ResultCount({required this.label, required this.value});

  final String label;
  final int value;

  @override
  Widget build(BuildContext context) {
    return Text(
      '$label: $value',
      style: Theme.of(context).textTheme.bodySmall,
    );
  }
}

class _AccountAvatar extends StatelessWidget {
  const _AccountAvatar({
    required this.name,
    required this.imageUrl,
    required this.radius,
  });

  final String name;
  final String? imageUrl;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final initial = name.isEmpty ? 'A' : name[0].toUpperCase();

    Widget fallback() => Center(
          child: Text(
            initial,
            style: TextStyle(
              color: Theme.of(context).colorScheme.onPrimary,
              fontWeight: FontWeight.bold,
              fontSize: radius,
            ),
          ),
        );

    return CircleAvatar(
      radius: radius,
      backgroundColor: Theme.of(context).colorScheme.primary,
      child: imageUrl != null && imageUrl!.isNotEmpty
          ? ClipOval(
              child: Image.network(
                imageUrl!,
                width: radius * 2,
                height: radius * 2,
                fit: BoxFit.cover,
                errorBuilder: (context, error, stackTrace) => fallback(),
              ),
            )
          : fallback(),
    );
  }
}
