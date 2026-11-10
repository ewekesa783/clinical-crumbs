import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../../core/auth/auth_providers.dart';
import '../../core/constants/spacing_tokens.dart';
import '../../features/settings/presentation/widgets/account_bottom_sheet.dart';

void _showAccountBottomSheet(BuildContext context) {
  final colors = Theme.of(context).colorScheme;

  showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: colors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
    ),
    clipBehavior: Clip.antiAlias,
    builder: (_) => const AccountBottomSheet(),
  );
}

class MedVaultShell extends ConsumerWidget {
  const MedVaultShell({
    required this.child,
    required this.onHomeSelected,
    required this.onLibrarySelected,
    required this.onQuestionBankSelected,
    required this.onSettingsSelected,
    super.key,
  });

  final Widget child;
  final VoidCallback onHomeSelected;
  final VoidCallback onLibrarySelected;
  final VoidCallback onQuestionBankSelected;
  final VoidCallback onSettingsSelected;

  int _selectedIndex(String location) {
    if (location == '/settings') return 3;
    if (location == '/question-bank' || location.startsWith('/question-bank/')) return 2;

    if (location == '/library' || location.startsWith('/library/')) {
      return 1;
    }

    return 0;
  }

  void _selectDestination(int index) {
    switch (index) {
      case 0:
        onHomeSelected();
      case 1:
        onLibrarySelected();
      case 2:
        onQuestionBankSelected();
      case 3:
        onSettingsSelected();
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final authUser = ref.watch(authStateProvider).valueOrNull?.session?.user;
    final metadata = authUser?.userMetadata ?? const <String, dynamic>{};
    final email = authUser?.email;
    final metadataName =
        (metadata['full_name'] ?? metadata['name'])?.toString().trim();
    final accountName = metadataName != null && metadataName.isNotEmpty
        ? metadataName
        : (email?.split('@').first ?? 'Your account');
    final avatarUrl =
        (metadata['avatar_url'] ?? metadata['picture'])?.toString();
    final location = GoRouterState.of(context).uri.path;
    final selectedIndex = _selectedIndex(location);
    final theme = Theme.of(context);

    if (kIsWeb && MediaQuery.sizeOf(context).width >= 1000) {
      return _DesktopMedVaultShell(
        selectedIndex: selectedIndex,
        accountName: accountName,
        email: email,
        avatarUrl: avatarUrl,
        onDestinationSelected: _selectDestination,
        onAccountPressed: () => _showAccountBottomSheet(context),
        onSearchPressed: () => context.go(
          '/library?focusSearch=${DateTime.now().microsecondsSinceEpoch}',
        ),
        child: child,
      );
    }

    return Scaffold(
      appBar: AppBar(
        leading: Builder(
          builder: (scaffoldContext) => IconButton(
            tooltip: 'Open navigation menu',
            icon: const Icon(Icons.menu),
            onPressed: () => Scaffold.of(scaffoldContext).openDrawer(),
          ),
        ),
        title: Text(
          'Clinical Crumbs',
          style: theme.textTheme.titleLarge?.copyWith(
            fontSize: (theme.textTheme.titleLarge?.fontSize ?? 22) + 1,
          ),
        ),
        actions: [
          if (selectedIndex == 0) ...[
            IconButton(
              tooltip: 'Search notes',
              onPressed: () => context.go(
                '/library?focusSearch=${DateTime.now().microsecondsSinceEpoch}',
              ),
              icon: const Icon(Icons.search),
            ),
            const SizedBox(width: 4),
          ],
          Padding(
            padding: const EdgeInsets.only(right: 12),
            child: IconButton(
              tooltip: authUser == null ? 'Sign in' : 'Your account',
              onPressed: () => _showAccountBottomSheet(context),
              icon: _AccountAvatar(
                name: accountName,
                email: email,
                imageUrl: avatarUrl,
                radius: 16,
              ),
            ),
          ),
        ],
      ),
      drawer: Drawer(
        child: SafeArea(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(
                  AppSpacing.lg,
                  AppSpacing.lg,
                  AppSpacing.md,
                  AppSpacing.lg,
                ),
                child: Row(
                  children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: Image.asset(
                        'assets/images/branding/clinical_crumbs_logo.png',
                        width: 36,
                        height: 36,
                        fit: BoxFit.contain,
                      ),
                    ),
                    const SizedBox(width: AppSpacing.md),
                    Expanded(
                      child: Text(
                        'Clinical Crumbs',
                        style: theme.textTheme.titleLarge?.copyWith(
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const Divider(height: 1),
              _AccountDrawerHeader(
                name: accountName,
                email: email,
                imageUrl: avatarUrl,
                onTap: () {
                  Navigator.of(context).pop();
                  WidgetsBinding.instance.addPostFrameCallback((_) {
                    if (context.mounted) {
                      _showAccountBottomSheet(context);
                    }
                  });
                },
              ),
              const SizedBox(height: AppSpacing.sm),
              _NavigationDrawerItem(
                icon: Icons.home_outlined,
                selectedIcon: Icons.home,
                label: 'Home',
                selected: selectedIndex == 0,
                onTap: () => _selectDestination(0),
              ),
              _NavigationDrawerItem(
                icon: Icons.menu_book_outlined,
                selectedIcon: Icons.menu_book,
                label: 'Library',
                selected: selectedIndex == 1,
                customIcon: true,
                onTap: () => _selectDestination(1),
              ),
              _NavigationDrawerItem(
                icon: Icons.quiz_outlined,
                selectedIcon: Icons.quiz,
                label: 'Question Bank',
                selected: selectedIndex == 2,
                onTap: () => _selectDestination(2),
              ),
              _NavigationDrawerItem(
                icon: Icons.settings_outlined,
                selectedIcon: Icons.settings,
                label: 'Settings',
                selected: selectedIndex == 3,
                onTap: () => _selectDestination(3),
              ),
              const Expanded(child: SizedBox()),
              Padding(
                padding: const EdgeInsets.fromLTRB(
                  AppSpacing.md,
                  AppSpacing.md,
                  AppSpacing.md,
                  AppSpacing.lg,
                ),
                child: FutureBuilder<PackageInfo>(
                  future: PackageInfo.fromPlatform(),
                  builder: (context, snapshot) {
                    final version = snapshot.data?.version;
                    return Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          'Clinical Crumbs',
                          textAlign: TextAlign.center,
                          style: theme.textTheme.bodyMedium?.copyWith(
                            fontWeight: FontWeight.w600,
                            color: theme.colorScheme.onSurfaceVariant,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          version == null ? '' : 'v$version',
                          textAlign: TextAlign.center,
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: theme.colorScheme.onSurfaceVariant,
                          ),
                        ),
                      ],
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      ),
      body: child,
    );
  }
}

class _AccountDrawerHeader extends StatelessWidget {
  const _AccountDrawerHeader({
    required this.name,
    required this.email,
    required this.imageUrl,
    required this.onTap,
  });

  final String name;
  final String? email;
  final String? imageUrl;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;

    return Padding(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.md,
        AppSpacing.md,
        AppSpacing.md,
        AppSpacing.sm,
      ),
      child: Material(
        color: colors.surfaceContainerLow,
        borderRadius: BorderRadius.circular(16),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.md),
            child: Row(
              children: [
                _AccountAvatar(
                  name: name,
                  email: email,
                  imageUrl: imageUrl,
                  radius: 24,
                ),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        email == null ? 'Sign in to Clinical Crumbs' : name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.titleSmall?.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 3),
                      Text(
                        email ?? 'Sync your library across devices',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: colors.onSurfaceVariant,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 4),
                Icon(Icons.chevron_right, color: colors.onSurfaceVariant),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _AccountAvatar extends StatelessWidget {
  const _AccountAvatar({
    required this.name,
    required this.email,
    required this.imageUrl,
    required this.radius,
  });

  final String name;
  final String? email;
  final String? imageUrl;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final initialSource =
        name.isNotEmpty ? name : (email?.isNotEmpty == true ? email! : 'A');

    Widget initials() => Text(
          initialSource[0].toUpperCase(),
          style: TextStyle(
            color: Theme.of(context).colorScheme.onPrimary,
            fontWeight: FontWeight.bold,
            fontSize: radius,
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
                errorBuilder: (context, error, stackTrace) => initials(),
              ),
            )
          : initials(),
    );
  }
}

class _NavigationDrawerItem extends StatelessWidget {
  const _NavigationDrawerItem({
    required this.icon,
    required this.selectedIcon,
    required this.label,
    required this.selected,
    required this.onTap,
    this.customIcon = false,
  });

  final IconData icon;
  final IconData selectedIcon;
  final String label;
  final bool selected;
  final VoidCallback onTap;
  final bool customIcon;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final highlight = colors.secondaryContainer;
    final foreground = selected ? colors.primary : colors.onSurface;

    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.sm,
        vertical: 3,
      ),
      child: InkWell(
        onTap: () {
          Navigator.of(context).pop();
          onTap();
        },
        borderRadius: BorderRadius.circular(24),
        child: Row(
          children: [
            Container(
              width: 48,
              height: 48,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: selected ? highlight : Colors.transparent,
                borderRadius: BorderRadius.circular(24),
              ),
              child: customIcon
                  ? _ThreeBooksIcon(color: foreground)
                  : Icon(selected ? selectedIcon : icon, color: foreground),
            ),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 160),
                height: 48,
                alignment: Alignment.centerLeft,
                padding: const EdgeInsets.only(left: AppSpacing.md),
                decoration: BoxDecoration(
                  color: selected ? highlight : Colors.transparent,
                  borderRadius: BorderRadius.circular(24),
                ),
                child: Text(label, style: TextStyle(color: foreground)),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ThreeBooksIcon extends StatelessWidget {
  const _ThreeBooksIcon({required this.color});

  final Color color;

  @override
  Widget build(BuildContext context) {
    return Icon(
      Icons.collections_bookmark,
      color: color,
      size: 32,
    );
  }
}

class _DesktopMedVaultShell extends StatelessWidget {
  const _DesktopMedVaultShell({
    required this.selectedIndex,
    required this.accountName,
    required this.email,
    required this.avatarUrl,
    required this.onDestinationSelected,
    required this.onAccountPressed,
    required this.onSearchPressed,
    required this.child,
  });

  final int selectedIndex;
  final String accountName;
  final String? email;
  final String? avatarUrl;
  final ValueChanged<int> onDestinationSelected;
  final VoidCallback onAccountPressed;
  final VoidCallback onSearchPressed;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    final sidebarColor =
        isDark ? const Color(0xFF0E141A) : const Color(0xFFE3D3BB);
    final borderColor =
        isDark ? const Color(0xFF1F2A33) : const Color(0xFFD4C3A8);
    final mutedColor =
        isDark ? const Color(0xFF9A8F7C) : const Color(0xFF5C5445);

    return Scaffold(
      backgroundColor: theme.scaffoldBackgroundColor,
      body: Row(
        children: [
          Container(
            width: 248,
            decoration: BoxDecoration(
              color: sidebarColor,
              border: Border(right: BorderSide(color: borderColor)),
            ),
            child: SafeArea(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(18, 28, 18, 32),
                    child: Row(
                      children: [
                        ClipRRect(
                          borderRadius: BorderRadius.circular(9),
                          child: Image.asset(
                            'assets/images/branding/clinical_crumbs_logo.png',
                            width: 30,
                            height: 30,
                            fit: BoxFit.contain,
                          ),
                        ),
                        const SizedBox(width: 11),
                        Expanded(
                          child: Text(
                            'Clinical Crumbs',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.titleLarge?.copyWith(
                              fontFamily: 'Fraunces',
                              fontSize: 21,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 18),
                    child: Text(
                      'WORKSPACE',
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: mutedColor,
                        letterSpacing: 1.2,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  const SizedBox(height: 10),
                  _DesktopNavigationItem(
                    icon: Icons.home_outlined,
                    selectedIcon: Icons.home,
                    label: 'Home',
                    selected: selectedIndex == 0,
                    onTap: () => onDestinationSelected(0),
                  ),
                  _DesktopNavigationItem(
                    icon: Icons.menu_book_outlined,
                    selectedIcon: Icons.menu_book,
                    label: 'Library',
                    selected: selectedIndex == 1,
                    onTap: () => onDestinationSelected(1),
                  ),
                  _DesktopNavigationItem(
                    icon: Icons.quiz_outlined,
                    selectedIcon: Icons.quiz,
                    label: 'Question Bank',
                    selected: selectedIndex == 2,
                    onTap: () => onDestinationSelected(2),
                  ),
                  _DesktopNavigationItem(
                    icon: Icons.settings_outlined,
                    selectedIcon: Icons.settings,
                    label: 'Settings',
                    selected: selectedIndex == 3,
                    onTap: () => onDestinationSelected(3),
                  ),
                  const Spacer(),
                  Padding(
                    padding: const EdgeInsets.all(14),
                    child: Material(
                      color: Colors.transparent,
                      borderRadius: BorderRadius.circular(14),
                      clipBehavior: Clip.antiAlias,
                      child: InkWell(
                        onTap: onAccountPressed,
                        child: Padding(
                          padding: const EdgeInsets.all(10),
                          child: Row(
                            children: [
                              _AccountAvatar(
                                name: accountName,
                                email: email,
                                imageUrl: avatarUrl,
                                radius: 18,
                              ),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      email == null ? 'Sign in' : accountName,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style:
                                          theme.textTheme.bodyMedium?.copyWith(
                                        fontWeight: FontWeight.w600,
                                      ),
                                    ),
                                    Text(
                                      email ?? 'Sync your library',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style:
                                          theme.textTheme.bodySmall?.copyWith(
                                        color: mutedColor,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              Icon(
                                Icons.more_horiz,
                                color: mutedColor,
                                size: 20,
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          Expanded(
            child: Column(
              children: [
                SafeArea(
                  bottom: false,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(56, 16, 56, 12),
                    child: Row(
                      children: [
                        Expanded(
                          child: ConstrainedBox(
                            constraints: const BoxConstraints(maxWidth: 620),
                            child: Material(
                              color: isDark
                                  ? const Color(0xFF111820)
                                  : const Color(0xFFF4EAD9),
                              borderRadius: BorderRadius.circular(14),
                              child: InkWell(
                                onTap: onSearchPressed,
                                borderRadius: BorderRadius.circular(14),
                                child: Container(
                                  height: 48,
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 16,
                                  ),
                                  decoration: BoxDecoration(
                                    border: Border.all(color: borderColor),
                                    borderRadius: BorderRadius.circular(14),
                                  ),
                                  child: Row(
                                    children: [
                                      Icon(
                                        Icons.search,
                                        color: mutedColor,
                                        size: 20,
                                      ),
                                      const SizedBox(width: 12),
                                      Expanded(
                                        child: Text(
                                          'Search your library...',
                                          style: theme.textTheme.bodyMedium
                                              ?.copyWith(color: mutedColor),
                                        ),
                                      ),
                                      Container(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 8,
                                          vertical: 4,
                                        ),
                                        decoration: BoxDecoration(
                                          border:
                                              Border.all(color: borderColor),
                                          borderRadius:
                                              BorderRadius.circular(6),
                                        ),
                                        child: Text(
                                          'Ctrl K',
                                          style: theme.textTheme.labelSmall
                                              ?.copyWith(color: mutedColor),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                        const Spacer(),
                        IconButton(
                          tooltip: email == null ? 'Sign in' : 'Your account',
                          onPressed: onAccountPressed,
                          icon: _AccountAvatar(
                            name: accountName,
                            email: email,
                            imageUrl: avatarUrl,
                            radius: 22,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                Expanded(child: child),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _DesktopNavigationItem extends StatelessWidget {
  const _DesktopNavigationItem({
    required this.icon,
    required this.selectedIcon,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final IconData icon;
  final IconData selectedIcon;
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    final foreground = selected
        ? (isDark ? const Color(0xFFF4EAD9) : const Color(0xFF0A0F14))
        : theme.colorScheme.onSurface;
    final selectedBackground =
        isDark ? const Color(0xFF1E2730) : const Color(0xFFD3C0A2);

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 2),
      child: Material(
        color: selected ? selectedBackground : Colors.transparent,
        borderRadius: BorderRadius.circular(10),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: SizedBox(
            height: 44,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Row(
                children: [
                  Icon(
                    selected ? selectedIcon : icon,
                    size: 20,
                    color: foreground,
                  ),
                  const SizedBox(width: 12),
                  Text(
                    label,
                    style: theme.textTheme.bodyMedium?.copyWith(
                      color: foreground,
                      fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
